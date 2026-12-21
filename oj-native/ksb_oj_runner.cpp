#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <poll.h>
#include <string>
#include <sys/resource.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>
#include <vector>

namespace {

struct RunnerConfig {
  int time_ms = 2000;
  int mem_mb = 128;
  int rlimit_as_mb = 0; // Only set for native C/C++ binaries, never JVM/V8
  int max_out = 65536;
  std::string cwd;
  std::string result_file;
  std::vector<std::string> cmd;
};

bool ParseArgs(int argc, char** argv, RunnerConfig* cfg) {
  int i = 1;
  while (i < argc) {
    std::string arg(argv[i]);
    if (arg == "--") {
      ++i;
      break;
    }
    if (i + 1 >= argc) return false;
    std::string val(argv[i + 1]);
    if (arg == "--time-ms") {
      cfg->time_ms = std::max(100, std::atoi(val.c_str()));
    } else if (arg == "--mem-mb") {
      cfg->mem_mb = std::max(16, std::atoi(val.c_str()));
    } else if (arg == "--rlimit-as-mb") {
      cfg->rlimit_as_mb = std::max(0, std::atoi(val.c_str()));
    } else if (arg == "--max-out") {
      cfg->max_out = std::max(1024, std::atoi(val.c_str()));
    } else if (arg == "--cwd") {
      cfg->cwd = val;
    } else if (arg == "--result-file") {
      cfg->result_file = val;
    } else {
      return false;
    }
    i += 2;
  }
  while (i < argc) {
    cfg->cmd.emplace_back(argv[i]);
    ++i;
  }
  return !cfg->cmd.empty();
}

long ReadVmRssKb(pid_t pid) {
  char path[64];
  std::snprintf(path, sizeof(path), "/proc/%d/status", static_cast<int>(pid));
  FILE* f = std::fopen(path, "r");
  if (!f) return 0;
  char line[256];
  long rss_kb = 0;
  while (std::fgets(line, sizeof(line), f)) {
    if (std::strncmp(line, "VmRSS:", 6) == 0) {
      long val = 0;
      if (std::sscanf(line + 6, "%ld", &val) == 1 && val > 0) {
        rss_kb = val;
      }
      break;
    }
  }
  std::fclose(f);
  return rss_kb;
}

const char* SignalName(int sig) {
  switch (sig) {
    case SIGKILL:
      return "SIGKILL";
    case SIGSEGV:
      return "SIGSEGV";
    case SIGXCPU:
      return "SIGXCPU";
    case SIGXFSZ:
      return "SIGXFSZ";
    case SIGABRT:
      return "SIGABRT";
    case SIGFPE:
      return "SIGFPE";
    case SIGPIPE:
      return "SIGPIPE";
    case SIGTERM:
      return "SIGTERM";
    case SIGILL:
      return "SIGILL";
    case SIGBUS:
      return "SIGBUS";
    default:
      return sig > 0 ? "SIGNAL" : "";
  }
}

void WriteAllFd(int fd, const char* buf, size_t len) {
  size_t off = 0;
  while (off < len) {
    ssize_t n = ::write(fd, buf + off, len - off);
    if (n > 0) {
      off += static_cast<size_t>(n);
    } else if (n < 0 && errno == EINTR) {
      continue;
    } else {
      break;
    }
  }
}

void WriteResultJson(
    const std::string& path,
    int exit_code,
    int sig,
    long cpu_time_ms,
    long wall_time_ms,
    long memory_kb,
    bool timed_out,
    bool memory_limit_exceeded,
    bool output_limit_exceeded) {
  if (path.empty()) return;
  FILE* f = std::fopen(path.c_str(), "wb");
  if (!f) return;
  std::fprintf(
      f,
      "{\"exitCode\":%d,\"signal\":%d,\"signalName\":\"%s\",\"cpuTimeMs\":%ld,"
      "\"wallTimeMs\":%ld,\"memoryKb\":%ld,\"timedOut\":%s,"
      "\"memoryLimitExceeded\":%s,\"outputLimitExceeded\":%s}\n",
      exit_code,
      sig,
      SignalName(sig),
      cpu_time_ms,
      wall_time_ms,
      memory_kb,
      timed_out ? "true" : "false",
      memory_limit_exceeded ? "true" : "false",
      output_limit_exceeded ? "true" : "false");
  std::fclose(f);
}

void SetNonBlocking(int fd) {
  int flags = ::fcntl(fd, F_GETFL, 0);
  if (flags >= 0) {
    ::fcntl(fd, F_SETFL, flags | O_NONBLOCK);
  }
}

void DrainPipe(
    int fd,
    int target_fd,
    size_t* written_total,
    size_t max_out,
    bool trigger_ole,
    bool* ole_flag,
    pid_t child_pid) {
  char buf[4096];
  for (;;) {
    ssize_t n = ::read(fd, buf, sizeof(buf));
    if (n > 0) {
      size_t count = static_cast<size_t>(n);
      if (*written_total < max_out) {
        size_t allow = std::min(count, max_out - *written_total);
        WriteAllFd(target_fd, buf, allow);
      }
      *written_total += count;
      if (trigger_ole && *written_total > max_out && !(*ole_flag)) {
        *ole_flag = true;
        ::kill(-child_pid, SIGKILL);
        break;
      }
    } else if (n < 0 && errno == EINTR) {
      continue;
    } else {
      break;
    }
  }
}

}  // namespace

int main(int argc, char** argv) {
  RunnerConfig cfg;
  if (!ParseArgs(argc, argv, &cfg)) {
    std::fprintf(stderr, "ksb-oj-runner: invalid arguments\n");
    return 2;
  }

  int stdout_pipe[2];
  int stderr_pipe[2];
  if (::pipe(stdout_pipe) != 0 || ::pipe(stderr_pipe) != 0) {
    std::fprintf(stderr, "ksb-oj-runner: pipe failed\n");
    return 1;
  }

  auto start_tp = std::chrono::steady_clock::now();
  pid_t pid = ::fork();
  if (pid < 0) {
    std::fprintf(stderr, "ksb-oj-runner: fork failed\n");
    return 1;
  }

  if (pid == 0) {
    // Child process
    ::setpgid(0, 0);
    ::close(stdout_pipe[0]);
    ::close(stderr_pipe[0]);
    ::dup2(stdout_pipe[1], STDOUT_FILENO);
    ::dup2(stderr_pipe[1], STDERR_FILENO);
    ::close(stdout_pipe[1]);
    ::close(stderr_pipe[1]);

    if (!cfg.cwd.empty()) {
      if (::chdir(cfg.cwd.c_str()) != 0) {
        _exit(126);
      }
    }

    // Kernel-level limits (compatible with cap_drop: ALL and no-new-privileges)
    struct rlimit rl{};
    rlim_t cpu_sec = static_cast<rlim_t>(std::max(1, (cfg.time_ms + 999) / 1000 + 1));
    rl.rlim_cur = cpu_sec;
    rl.rlim_max = cpu_sec;
    ::setrlimit(RLIMIT_CPU, &rl);

    rl.rlim_cur = 4ULL * 1024ULL * 1024ULL;
    rl.rlim_max = 4ULL * 1024ULL * 1024ULL;
    ::setrlimit(RLIMIT_FSIZE, &rl);

    rl.rlim_cur = 0;
    rl.rlim_max = 0;
    ::setrlimit(RLIMIT_CORE, &rl);

    if (cfg.rlimit_as_mb > 0) {
      rlim_t as_bytes = static_cast<rlim_t>(cfg.rlimit_as_mb) * 1024ULL * 1024ULL;
      rl.rlim_cur = as_bytes;
      rl.rlim_max = as_bytes;
      ::setrlimit(RLIMIT_AS, &rl);
    }

    std::vector<char*> child_argv;
    child_argv.reserve(cfg.cmd.size() + 1);
    for (auto& s : cfg.cmd) {
      child_argv.push_back(const_cast<char*>(s.c_str()));
    }
    child_argv.push_back(nullptr);

    ::execvp(child_argv[0], child_argv.data());
    const char* msg = "ksb-oj-runner: execvp failed\n";
    WriteAllFd(STDERR_FILENO, msg, std::strlen(msg));
    _exit(127);
  }

  // Parent monitor
  ::setpgid(pid, pid);
  ::close(stdout_pipe[1]);
  ::close(stderr_pipe[1]);
  SetNonBlocking(stdout_pipe[0]);
  SetNonBlocking(stderr_pipe[0]);

  bool out_open = true;
  bool err_open = true;
  bool reaped = false;
  int status = 0;
  struct rusage ru{};
  bool timed_out = false;
  bool mle = false;
  bool ole = false;
  long peak_rss_kb = 0;
  size_t out_bytes = 0;
  size_t err_bytes = 0;
  int tick = 0;

  const long wall_soft_limit_ms = static_cast<long>(cfg.time_ms) + 250;
  const long max_rss_kb = static_cast<long>(cfg.mem_mb) * 1024L;
  const size_t max_out = static_cast<size_t>(cfg.max_out);

  while (!reaped || out_open || err_open) {
    struct pollfd pfds[2];
    nfds_t nfds = 0;
    int out_idx = -1, err_idx = -1;
    if (out_open) {
      out_idx = static_cast<int>(nfds);
      pfds[nfds].fd = stdout_pipe[0];
      pfds[nfds].events = POLLIN | POLLHUP | POLLERR;
      ++nfds;
    }
    if (err_open) {
      err_idx = static_cast<int>(nfds);
      pfds[nfds].fd = stderr_pipe[0];
      pfds[nfds].events = POLLIN | POLLHUP | POLLERR;
      ++nfds;
    }

    if (nfds > 0) {
      ::poll(pfds, nfds, 15);
    } else if (!reaped) {
      ::usleep(10000);
    }

    if (out_open) {
      DrainPipe(stdout_pipe[0], STDOUT_FILENO, &out_bytes, max_out, true, &ole, pid);
      if (out_idx >= 0 && (pfds[out_idx].revents & (POLLHUP | POLLERR))) {
        DrainPipe(stdout_pipe[0], STDOUT_FILENO, &out_bytes, max_out, true, &ole, pid);
        ::close(stdout_pipe[0]);
        out_open = false;
      }
    }

    if (err_open) {
      DrainPipe(stderr_pipe[0], STDERR_FILENO, &err_bytes, max_out, false, &ole, pid);
      if (err_idx >= 0 && (pfds[err_idx].revents & (POLLHUP | POLLERR))) {
        DrainPipe(stderr_pipe[0], STDERR_FILENO, &err_bytes, max_out, false, &ole, pid);
        ::close(stderr_pipe[0]);
        err_open = false;
      }
    }

    if (!reaped) {
      long elapsed_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                            std::chrono::steady_clock::now() - start_tp)
                            .count();
      if ((tick % 2) == 0) {
        long cur_rss = ReadVmRssKb(pid);
        if (cur_rss > peak_rss_kb) peak_rss_kb = cur_rss;
        if (max_rss_kb > 0 && cur_rss > max_rss_kb && !mle) {
          mle = true;
          ::kill(-pid, SIGKILL);
        }
      }
      if (elapsed_ms > wall_soft_limit_ms && !timed_out) {
        timed_out = true;
        ::kill(-pid, SIGKILL);
      }

      pid_t w = ::wait4(pid, &status, WNOHANG, &ru);
      if (w == pid) {
        reaped = true;
      } else if (w < 0 && errno == ECHILD) {
        reaped = true;
      }
      ++tick;
    }

    if (reaped && (out_open || err_open)) {
      if (out_open) {
        DrainPipe(stdout_pipe[0], STDOUT_FILENO, &out_bytes, max_out, true, &ole, pid);
        ::close(stdout_pipe[0]);
        out_open = false;
      }
      if (err_open) {
        DrainPipe(stderr_pipe[0], STDERR_FILENO, &err_bytes, max_out, false, &ole, pid);
        ::close(stderr_pipe[0]);
        err_open = false;
      }
    }
  }

  // Guarantee no surviving child processes in the process group
  ::kill(-pid, SIGKILL);

  long wall_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                     std::chrono::steady_clock::now() - start_tp)
                     .count();
  double cpu_ms_d =
      static_cast<double>(ru.ru_utime.tv_sec) * 1000.0 +
      static_cast<double>(ru.ru_utime.tv_usec) / 1000.0 +
      static_cast<double>(ru.ru_stime.tv_sec) * 1000.0 +
      static_cast<double>(ru.ru_stime.tv_usec) / 1000.0;
  long cpu_ms = static_cast<long>(std::llround(cpu_ms_d));
  long memory_kb = std::max(peak_rss_kb, static_cast<long>(ru.ru_maxrss));

  int exit_code = -1;
  int sig = 0;
  if (WIFEXITED(status)) {
    exit_code = WEXITSTATUS(status);
  } else if (WIFSIGNALED(status)) {
    sig = WTERMSIG(status);
  }

  if (sig == SIGXCPU || cpu_ms > cfg.time_ms) {
    timed_out = true;
  }
  if (!ole && !timed_out && max_rss_kb > 0 && memory_kb > max_rss_kb) {
    mle = true;
  }

  WriteResultJson(
      cfg.result_file,
      exit_code,
      sig,
      cpu_ms,
      wall_ms,
      memory_kb,
      timed_out,
      mle,
      ole);

  if (ole || mle || timed_out) return 0;
  if (sig != 0) return 128 + sig;
  return exit_code >= 0 ? exit_code : 1;
}
