import { spawn } from 'node:child_process';
import fs from 'node:fs';
import nodeModule from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { nativeCompareZoj } from './nativeAccel.js';
import type {
  OjEngineStatus,
  OjLanguage,
  OjProblemConfig,
  OjRuntimeInfo,
  OjTestCaseResult,
  OjTestPair,
  OjVerdict,
} from '../../shared/types.js';

/**
 * HUSTOJ core result codes (`jresult` constants in `judge_client.cc` / `const.inc.php`)
 */
export const HUSTOJ_RESULT_CODES = {
  OJ_WT0: 0,
  OJ_CI: 2,
  OJ_RI: 3,
  OJ_AC: 4,
  OJ_PE: 5,
  OJ_WA: 6,
  OJ_TL: 7,
  OJ_ML: 8,
  OJ_OL: 9,
  OJ_RE: 10,
  OJ_CE: 11,
  OJ_TR: 13,
} as const;

export const VERDICT_TO_HUSTOJ_CODE: Record<OjVerdict, number> = {
  AC: HUSTOJ_RESULT_CODES.OJ_AC,
  PE: HUSTOJ_RESULT_CODES.OJ_PE,
  PC: HUSTOJ_RESULT_CODES.OJ_WA,
  WA: HUSTOJ_RESULT_CODES.OJ_WA,
  TLE: HUSTOJ_RESULT_CODES.OJ_TL,
  MLE: HUSTOJ_RESULT_CODES.OJ_ML,
  OLE: HUSTOJ_RESULT_CODES.OJ_OL,
  RE: HUSTOJ_RESULT_CODES.OJ_RE,
  CE: HUSTOJ_RESULT_CODES.OJ_CE,
};

export const OJ_VERDICT_LABELS: Record<OjVerdict, string> = {
  AC: '答案正确',
  PE: '格式错误',
  PC: '部分正确',
  WA: '答案错误',
  TLE: '运行超时',
  MLE: '内存超限',
  OLE: '输出超限',
  RE: '运行时错误',
  CE: '编译错误',
};

const MAX_OUTPUT_BYTES = 65536;

const DANGEROUS_CODE_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  {
    re: /\b(?:os\.system|os\.popen|os\.spawn|os\.exec|os\.fork|os\.kill|os\.chmod|os\.chown)\b/,
    reason: '安全拦截 (OJ_RE)：沙箱禁止调用系统进程或权限变更接口',
  },
  {
    re: /\b(?:subprocess|pty|ctypes|multiprocessing|fcntl|signal)\b/,
    reason: '安全拦截 (OJ_RE)：沙箱禁止加载底层进程控制模块',
  },
  {
    re: /\b(?:__import__\s*\(\s*['"](?:os|subprocess|ctypes)['"]|eval\s*\(|exec\s*\()/,
    reason: '安全拦截 (OJ_RE)：禁止动态导入受限模块或执行 eval/exec',
  },
  {
    re: /\b(?:child_process|cluster|worker_threads)\b/,
    reason: '安全拦截 (OJ_RE)：Node 沙箱禁止创建子进程',
  },
  {
    re: /\b(?:system|popen|fork|execl|execv|execve)\s*\(/,
    reason: '安全拦截 (OJ_RE)：C/C++ 沙箱禁止创建子进程或执行系统命令',
  },
  {
    re: /shutil\.rmtree\s*\(\s*['"]\/['"]|rmSync\s*\(\s*['"]\/['"]/,
    reason: '安全拦截 (OJ_RE)：禁止越权删除根目录文件',
  },
  {
    re: /\b(?:ProcessBuilder|Runtime\s*\.\s*getRuntime\s*\(\s*\)\s*\.\s*exec)\b/,
    reason: '安全拦截 (OJ_RE)：Java 沙箱禁止创建外部系统进程',
  },
];

export function stripMarkdownCodeFence(raw: string): string {
  const s = (raw ?? '').replace(/\r\n/g, '\n').trim();
  const m = s.match(/^```[a-zA-Z0-9_+#-]*\s*\n([\s\S]*?)```$/);
  if (m) return m[1].trim();
  const anyFence = s.match(/```[a-zA-Z0-9_+#-]*\s*\n([\s\S]*?)```/);
  if (anyFence) return anyFence[1].trim();
  return s;
}

/**
 * HUSTOJ `compare_zoj` stream-based comparison:
 * 1. Trim right-hand trailing spaces on each line & trailing blank lines -> if equal, OJ_AC (4)
 * 2. Strip all whitespace tokens -> if equal, OJ_PE (5) Presentation Error
 * 3. Otherwise report first differing line -> OJ_WA (6) Wrong Answer
 */
export function compareZoj(
  stdOutRaw: string,
  userOutRaw: string
): { status: 'AC' | 'PE' | 'WA'; resultCode: number; detail: string } {
  return nativeCompareZoj(stdOutRaw ?? '', userOutRaw ?? '', () => {
    const normalizeLineEndsAndRtrim = (raw: string): string => {
      const lines = (raw ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
      const trimmedLines = lines.map((l) => l.replace(/[ \t]+$/g, ''));
      while (trimmedLines.length > 0 && trimmedLines[trimmedLines.length - 1] === '') {
        trimmedLines.pop();
      }
      return trimmedLines.join('\n');
    };

    const stdNorm = normalizeLineEndsAndRtrim(stdOutRaw);
    const usrNorm = normalizeLineEndsAndRtrim(userOutRaw);

    if (stdNorm === usrNorm) {
      return {
        status: 'AC',
        resultCode: HUSTOJ_RESULT_CODES.OJ_AC,
        detail: '输出与标准答案完全一致 (OJ_AC)',
      };
    }

    const stdCompact = stdNorm.replace(/\s+/g, '');
    const usrCompact = usrNorm.replace(/\s+/g, '');
    if (stdCompact === usrCompact && stdCompact.length > 0) {
      return {
        status: 'PE',
        resultCode: HUSTOJ_RESULT_CODES.OJ_PE,
        detail: '格式错误 (OJ_PE)：非空白输出正确，但空格或换行符格式与标准输出不一致',
      };
    }

    const stdLines = stdNorm ? stdNorm.split('\n') : [];
    const usrLines = usrNorm ? usrNorm.split('\n') : [];
    const maxLen = Math.max(stdLines.length, usrLines.length);
    let diffLine = 1;
    let expectedPreview = '';
    let actualPreview = '';
    for (let i = 0; i < maxLen; i += 1) {
      if ((stdLines[i] ?? '') !== (usrLines[i] ?? '')) {
        diffLine = i + 1;
        expectedPreview = (stdLines[i] ?? '<EOF>').slice(0, 60);
        actualPreview = (usrLines[i] ?? '<EOF>').slice(0, 60);
        break;
      }
    }

    return {
      status: 'WA',
      resultCode: HUSTOJ_RESULT_CODES.OJ_WA,
      detail: `第 ${diffLine} 行输出不符 (OJ_WA)：期望 "${expectedPreview}"，实际 "${actualPreview}"`,
    };
  });
}

/**
 * HUSTOJ Prepend + User Template + Append concatenation
 */
export function assembleSourceWithConfig(
  userCode: string,
  language: OjLanguage,
  config?: Partial<OjProblemConfig> | null
): string {
  const prepend = config?.prependCode?.[language]?.trim() || '';
  const append = config?.appendCode?.[language]?.trim() || '';
  if (!prepend && !append) return userCode;
  return [prepend, userCode, append].filter(Boolean).join('\n\n');
}

export function extractStarterTemplate(
  _stem: string,
  _referenceAnswer: string,
  language: OjLanguage = 'python3',
  config?: Partial<OjProblemConfig> | null
): string {
  const explicitTpl = config?.templateCode?.[language]?.trim();
  if (explicitTpl) return `${explicitTpl}\n`;

  if (language === 'java') {
    return `import java.util.*;\n\npublic class Main {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        // 请在此处编写你的 Java 21 实现代码\n    }\n}\n`;
  }
  if (language === 'cpp') {
    return `#include <iostream>\n#include <string>\nusing namespace std;\n\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    // 请在此处编写你的 C++ 实现代码\n    return 0;\n}\n`;
  }
  if (language === 'c') {
    return `#include <stdio.h>\n#include <stdlib.h>\n\nint main() {\n    // 请在此处编写你的 C 语言实现代码\n    return 0;\n}\n`;
  }
  if (language === 'typescript') {
    return `const fs = require('node:fs');\nconst input: string = fs.readFileSync(0, 'utf8').trim();\n// 请在此处处理 input 并 console.log 输出结果\n`;
  }
  if (language === 'javascript') {
    return `const fs = require('node:fs');\nconst input = fs.readFileSync(0, 'utf8').trim();\n// 请在此处处理 input 并 console.log 输出结果\n`;
  }

  return `# -*- coding: utf-8 -*-\nimport sys\n\ndef solve():\n    data = sys.stdin.read().strip()\n    # 请在此处实现逻辑并 print 输出\n    pass\n\nif __name__ == "__main__":\n    solve()\n`;
}

export function detectSubmissionLanguage(
  userCode: string,
  stem = '',
  referenceAnswer = ''
): OjLanguage {
  const sample = (userCode || '').trim() || stripMarkdownCodeFence(referenceAnswer || '') || stem || '';
  if (/\bpublic\s+static\s+void\s+main\s*\(|\bSystem\.out\.print|\bimport\s+java\./.test(sample)) {
    return 'java';
  }
  if (
    /#include\s*<(?:iostream|vector|string|algorithm|map|set|queue|cmath|bits\/stdc\+\+\.h)>|\busing\s+namespace\s+std\b|\bstd::/.test(
      sample
    )
  ) {
    return 'cpp';
  }
  if (/#include\s*<stdio\.h>|\bscanf\s*\(|\bprintf\s*\(/.test(sample)) {
    return 'c';
  }
  if (
    /\b(?:const|let|function)\b[\s\S]*?:\s*(?:number|string|boolean|Record<|Array<)\b|\binterface\s+[A-Z]\w*\s*\{/.test(
      sample
    )
  ) {
    return 'typescript';
  }
  if (/\bconsole\.log\s*\(|\bfs\.readFileSync\s*\(/.test(sample)) {
    return 'javascript';
  }
  return 'python3';
}

function checkCodeSafety(code: string): string | null {
  for (const item of DANGEROUS_CODE_PATTERNS) {
    if (item.re.test(code)) return item.reason;
  }
  return null;
}

const binCache = new Map<string, string | null>();

async function spawnOnce(
  bin: string,
  args: string[],
  opts: {
    cwd: string;
    stdin: string;
    timeoutMs: number;
    env: NodeJS.ProcessEnv;
    maxOutputBytes?: number;
  }
): Promise<{
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  outputLimitExceeded: boolean;
  timeMs: number;
  notFound: boolean;
}> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let stdout = '';
    let stderr = '';
    let finished = false;
    let timedOut = false;
    let outputLimitExceeded = false;
    const maxBytes = opts.maxOutputBytes ?? MAX_OUTPUT_BYTES;

    const proc = spawn(bin, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    proc.stdin.on('error', () => {});

    const timer = setTimeout(() => {
      if (finished) return;
      timedOut = true;
      proc.kill('SIGKILL');
    }, opts.timeoutMs);

    proc.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length + chunk.length > maxBytes) {
        stdout += chunk.toString('utf8').slice(0, Math.max(0, maxBytes - stdout.length));
        if (!outputLimitExceeded) {
          outputLimitExceeded = true;
          proc.kill('SIGKILL');
        }
      } else {
        stdout += chunk.toString('utf8');
      }
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < maxBytes) {
        stderr += chunk.toString('utf8').slice(0, maxBytes - stderr.length);
      }
    });

    proc.on('error', (err: NodeJS.ErrnoException) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({
        code: -1,
        signal: null,
        stdout,
        stderr: err.message,
        timedOut: false,
        outputLimitExceeded: false,
        timeMs: Date.now() - startedAt,
        notFound: err.code === 'ENOENT',
      });
    });

    proc.on('close', (exitCode, sig) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({
        code: exitCode,
        signal: sig,
        stdout,
        stderr,
        timedOut,
        outputLimitExceeded,
        timeMs: Date.now() - startedAt,
        notFound: false,
      });
    });

    try {
      if (opts.stdin) {
        proc.stdin.write(opts.stdin);
      }
      proc.stdin.end();
    } catch {
      // ignore closed stdin
    }
  });
}

async function probeBinary(
  candidates: string[]
): Promise<{ binary: string; version: string } | null> {
  const tmpDir = os.tmpdir();
  const baseEnv = { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin' };
  for (const cand of candidates) {
    for (const flag of ['--version', '-version']) {
      const res = await spawnOnce(cand, [flag], {
        cwd: tmpDir,
        stdin: '',
        timeoutMs: 1500,
        env: baseEnv,
      });
      if (!res.notFound && res.code === 0) {
        const versionLine =
          `${res.stdout}\n${res.stderr}`
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find(Boolean) || cand;
        return { binary: cand, version: versionLine.slice(0, 80) };
      }
    }
  }
  return null;
}

async function resolveBinary(candidates: string[]): Promise<string | null> {
  const key = candidates.join(',');
  if (binCache.has(key)) return binCache.get(key) ?? null;
  const hit = await probeBinary(candidates);
  const bin = hit ? hit.binary : null;
  binCache.set(key, bin);
  return bin;
}

let runtimeCache: {
  expiresAt: number;
  data: Partial<Record<OjLanguage, OjRuntimeInfo>>;
} | null = null;

export async function detectLocalOjRuntimes(
  forceRefresh = false
): Promise<Partial<Record<OjLanguage, OjRuntimeInfo>>> {
  if (!forceRefresh && runtimeCache && runtimeCache.expiresAt > Date.now()) {
    return runtimeCache.data;
  }

  const [pyProbe, gppProbe, gccProbe, javacProbe, javaProbe] = await Promise.all([
    probeBinary(['python3', 'python']),
    probeBinary(['g++', 'clang++']),
    probeBinary(['gcc', 'clang']),
    probeBinary(['javac']),
    probeBinary(['java']),
  ]);

  const nodeVer = process.version || 'node';
  const javaOk = Boolean(javacProbe && javaProbe);
  const runtimes: Partial<Record<OjLanguage, OjRuntimeInfo>> = {
    python3: pyProbe
      ? { available: true, binary: pyProbe.binary, version: pyProbe.version }
      : { available: false, binary: 'python3', version: '' },
    cpp: gppProbe
      ? { available: true, binary: gppProbe.binary, version: gppProbe.version }
      : { available: false, binary: 'g++', version: '' },
    c: gccProbe
      ? { available: true, binary: gccProbe.binary, version: gccProbe.version }
      : { available: false, binary: 'gcc', version: '' },
    javascript: {
      available: true,
      binary: path.basename(process.execPath),
      version: `Node.js ${nodeVer}`,
    },
    typescript: {
      available: true,
      binary: path.basename(process.execPath),
      version: `Node.js ${nodeVer} (strip-types)`,
    },
    java: javaOk
      ? {
          available: true,
          binary: javacProbe!.binary,
          version: javacProbe!.version || javaProbe!.version,
        }
      : { available: false, binary: 'javac', version: '' },
  };

  runtimeCache = {
    expiresAt: Date.now() + 60_000,
    data: runtimes,
  };
  return runtimes;
}

/**
 * Wrap Python source execution with POSIX `resource.setrlimit` (`RLIMIT_CPU`, `RLIMIT_FSIZE`, `RLIMIT_DATA`)
 * matching HUSTOJ `judge_client` sandbox enforcement where `resource` module exists (Linux).
 */
function buildPythonRlimitLauncher(targetScript: string, timeoutMs: number, memoryMb: number): string {
  const cpuSec = Math.max(1, Math.ceil(timeoutMs / 1000) + 1);
  const fsizeBytes = 4 * 1024 * 1024; // 4MB file write cap
  const dataBytes = Math.max(32, Math.min(512, memoryMb)) * 1024 * 1024;
  return `
import runpy, sys
try:
    import resource
    resource.setrlimit(resource.RLIMIT_CPU, (${cpuSec}, ${cpuSec}))
    resource.setrlimit(resource.RLIMIT_FSIZE, (${fsizeBytes}, ${fsizeBytes}))
    try:
        resource.setrlimit(resource.RLIMIT_DATA, (${dataBytes}, ${dataBytes}))
    except Exception:
        pass
except Exception:
    pass
sys.path.insert(0, ${JSON.stringify(path.dirname(targetScript))})
runpy.run_path(${JSON.stringify(targetScript)}, run_name="__main__")
`.trim();
}

export interface SandboxRunResult {
  ok: boolean;
  verdict: OjVerdict;
  resultCode: number;
  stdout: string;
  stderr: string;
  timeMs: number;
  memoryKb: number;
  runtimeAvailable: boolean;
  judgedBy?: 'kaoshibao-oj' | 'local';
}

interface CompiledProgram {
  tempDir: string;
  runBin: string;
  runArgs: string[];
  env: NodeJS.ProcessEnv;
  timeLimitMs: number;
  memoryLimitMb: number;
}

async function prepareCompiledProgram(opts: {
  language: OjLanguage;
  sourceCode: string;
  timeLimitMs: number;
  memoryLimitMb: number;
}): Promise<
  | { ok: true; compiled: CompiledProgram }
  | {
      ok: false;
      verdict: OjVerdict;
      resultCode: number;
      stderr: string;
      timeMs: number;
      runtimeAvailable: boolean;
      tempDir: string;
    }
> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prismq-hustoj-'));
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: tempDir,
    PYTHONIOENCODING: 'utf-8',
    PYTHONDONTWRITEBYTECODE: '1',
  };

  if (opts.language === 'typescript') {
    const entry = path.join(tempDir, 'main.ts');
    const stripFn = (
      nodeModule as unknown as {
        stripTypeScriptTypes?: (code: string, options?: { mode?: 'strip' }) => string;
      }
    ).stripTypeScriptTypes;
    let strippedJs = opts.sourceCode;
    if (typeof stripFn === 'function') {
      try {
        strippedJs = stripFn(opts.sourceCode, { mode: 'strip' });
      } catch (err) {
        return {
          ok: false,
          verdict: 'CE',
          resultCode: HUSTOJ_RESULT_CODES.OJ_CE,
          stderr: err instanceof Error ? err.message : 'TypeScript 语法编译失败 (OJ_CE)',
          timeMs: 0,
          runtimeAvailable: true,
          tempDir,
        };
      }
    }
    const checkFile = path.join(tempDir, '_check.js');
    fs.writeFileSync(checkFile, strippedJs, 'utf8');
    const syntaxRes = await spawnOnce(process.execPath, ['--no-warnings', '--check', checkFile], {
      cwd: tempDir,
      stdin: '',
      timeoutMs: 3000,
      env,
    });
    try {
      fs.rmSync(checkFile, { force: true });
    } catch {
      // ignore
    }
    if (syntaxRes.code !== 0) {
      return {
        ok: false,
        verdict: 'CE',
        resultCode: HUSTOJ_RESULT_CODES.OJ_CE,
        stderr: syntaxRes.stderr || 'TypeScript 语法编译失败 (OJ_CE)',
        timeMs: syntaxRes.timeMs,
        runtimeAvailable: true,
        tempDir,
      };
    }
    fs.writeFileSync(entry, opts.sourceCode, 'utf8');
    return {
      ok: true,
      compiled: {
        tempDir,
        runBin: process.execPath,
        runArgs: [
          '--no-warnings',
          `--max-old-space-size=${Math.max(32, Math.min(256, opts.memoryLimitMb))}`,
          entry,
        ],
        env,
        timeLimitMs: opts.timeLimitMs,
        memoryLimitMb: opts.memoryLimitMb,
      },
    };
  }

  if (opts.language === 'java') {
    const [javacBin, javaBin] = await Promise.all([
      resolveBinary(['javac']),
      resolveBinary(['java']),
    ]);
    if (!javacBin || !javaBin) {
      return {
        ok: false,
        verdict: 'CE',
        resultCode: HUSTOJ_RESULT_CODES.OJ_CE,
        stderr: '当前判题沙箱未安装 OpenJDK 21 (javac/java)',
        timeMs: 0,
        runtimeAvailable: false,
        tempDir,
      };
    }
    const pubClassMatch = opts.sourceCode.match(/public\s+class\s+([A-Za-z_$][\w$]*)/);
    const mainMethodClassMatch = opts.sourceCode.match(
      /class\s+([A-Za-z_$][\w$]*)[\s\S]*?public\s+static\s+void\s+main\s*\(/
    );
    const mainClass = pubClassMatch?.[1] || mainMethodClassMatch?.[1] || 'Main';
    const srcFile = path.join(tempDir, `${mainClass}.java`);
    fs.writeFileSync(srcFile, opts.sourceCode, 'utf8');
    const compRes = await spawnOnce(
      javacBin,
      ['-encoding', 'UTF-8', '-J-XX:-UsePerfData', '-J-Xms16m', '-J-Xmx192m', srcFile],
      {
        cwd: tempDir,
        stdin: '',
        timeoutMs: 10000,
        env,
      }
    );
    if (compRes.code !== 0) {
      return {
        ok: false,
        verdict: 'CE',
        resultCode: HUSTOJ_RESULT_CODES.OJ_CE,
        stderr: compRes.stderr || 'Java 编译错误 (OJ_CE)',
        timeMs: compRes.timeMs,
        runtimeAvailable: true,
        tempDir,
      };
    }
    return {
      ok: true,
      compiled: {
        tempDir,
        runBin: javaBin,
        runArgs: [
          '-Dfile.encoding=UTF-8',
          '-XX:-UsePerfData',
          '-XX:+UseSerialGC',
          '-XX:TieredStopAtLevel=1',
          '-Xms16m',
          `-Xmx${Math.max(64, Math.min(256, opts.memoryLimitMb))}m`,
          '-cp',
          tempDir,
          mainClass,
        ],
        env,
        timeLimitMs: Math.max(1500, opts.timeLimitMs),
        memoryLimitMb: opts.memoryLimitMb,
      },
    };
  }

  if (opts.language === 'javascript') {
    const entry = path.join(tempDir, 'main.js');
    fs.writeFileSync(entry, opts.sourceCode, 'utf8');
    const syntaxRes = await spawnOnce(process.execPath, ['--check', entry], {
      cwd: tempDir,
      stdin: '',
      timeoutMs: 2500,
      env,
    });
    if (syntaxRes.code !== 0) {
      return {
        ok: false,
        verdict: 'CE',
        resultCode: HUSTOJ_RESULT_CODES.OJ_CE,
        stderr: syntaxRes.stderr || 'JavaScript 语法编译失败 (OJ_CE)',
        timeMs: syntaxRes.timeMs,
        runtimeAvailable: true,
        tempDir,
      };
    }
    return {
      ok: true,
      compiled: {
        tempDir,
        runBin: process.execPath,
        runArgs: [`--max-old-space-size=${Math.max(32, Math.min(256, opts.memoryLimitMb))}`, entry],
        env,
        timeLimitMs: opts.timeLimitMs,
        memoryLimitMb: opts.memoryLimitMb,
      },
    };
  }

  if (opts.language === 'c' || opts.language === 'cpp') {
    const isCpp = opts.language === 'cpp';
    const compiler = await resolveBinary(isCpp ? ['g++', 'clang++'] : ['gcc', 'clang']);
    if (!compiler) {
      return {
        ok: false,
        verdict: 'CE',
        resultCode: HUSTOJ_RESULT_CODES.OJ_CE,
        stderr: `当前服务器容器未安装 ${isCpp ? 'g++' : 'gcc'} 编译器，请选择 Python 3 或 JavaScript 运行`,
        timeMs: 0,
        runtimeAvailable: false,
        tempDir,
      };
    }
    const srcFile = path.join(tempDir, isCpp ? 'Main.cc' : 'Main.c');
    const exeFile = path.join(tempDir, process.platform === 'win32' ? 'Main.exe' : 'Main');
    fs.writeFileSync(srcFile, opts.sourceCode, 'utf8');
    const compArgs = isCpp
      ? ['-fno-asm', '-O2', '-Wall', '-lm', '--static', '-std=c++17', srcFile, '-o', exeFile]
      : ['-fno-asm', '-O2', '-Wall', '-lm', srcFile, '-o', exeFile];
    const compRes = await spawnOnce(compiler, compArgs, {
      cwd: tempDir,
      stdin: '',
      timeoutMs: 6000,
      env,
    });
    if (compRes.code !== 0) {
      return {
        ok: false,
        verdict: 'CE',
        resultCode: HUSTOJ_RESULT_CODES.OJ_CE,
        stderr: compRes.stderr || 'C/C++ 编译错误 (OJ_CE)',
        timeMs: compRes.timeMs,
        runtimeAvailable: true,
        tempDir,
      };
    }
    return {
      ok: true,
      compiled: {
        tempDir,
        runBin: exeFile,
        runArgs: [],
        env,
        timeLimitMs: opts.timeLimitMs,
        memoryLimitMb: opts.memoryLimitMb,
      },
    };
  }

  // Python 3
  const pyBin = await resolveBinary(['python3', 'python']);
  if (!pyBin) {
    return {
      ok: false,
      verdict: 'RE',
      resultCode: HUSTOJ_RESULT_CODES.OJ_RE,
      stderr: '当前运行容器未安装 python3 解释器，已切换静态规范检查',
      timeMs: 0,
      runtimeAvailable: false,
      tempDir,
    };
  }

  const entry = path.join(tempDir, 'Main.py');
  const launcher = path.join(tempDir, '_runner.py');
  fs.writeFileSync(entry, opts.sourceCode, 'utf8');
  fs.writeFileSync(
    launcher,
    buildPythonRlimitLauncher(entry, opts.timeLimitMs, opts.memoryLimitMb),
    'utf8'
  );

  const compileRes = await spawnOnce(pyBin, ['-I', '-B', '-m', 'py_compile', entry], {
    cwd: tempDir,
    stdin: '',
    timeoutMs: 2500,
    env,
  });
  if (compileRes.code !== 0) {
    return {
      ok: false,
      verdict: 'CE',
      resultCode: HUSTOJ_RESULT_CODES.OJ_CE,
      stderr: compileRes.stderr || 'Python 语法编译错误 (OJ_CE)',
      timeMs: compileRes.timeMs,
      runtimeAvailable: true,
      tempDir,
    };
  }

  return {
    ok: true,
    compiled: {
      tempDir,
      runBin: pyBin,
      runArgs: ['-I', '-B', launcher],
      env,
      timeLimitMs: opts.timeLimitMs,
      memoryLimitMb: opts.memoryLimitMb,
    },
  };
}

async function executePreparedOnce(
  compiled: CompiledProgram,
  stdin: string
): Promise<SandboxRunResult> {
  const res = await spawnOnce(compiled.runBin, compiled.runArgs, {
    cwd: compiled.tempDir,
    stdin,
    timeoutMs: compiled.timeLimitMs,
    env: compiled.env,
    maxOutputBytes: MAX_OUTPUT_BYTES,
  });

  if (res.outputLimitExceeded) {
    return {
      ok: false,
      verdict: 'OLE',
      resultCode: HUSTOJ_RESULT_CODES.OJ_OL,
      stdout: res.stdout,
      stderr: `输出超过 ${Math.round(MAX_OUTPUT_BYTES / 1024)}KB 上限 (OJ_OLE)`,
      timeMs: res.timeMs,
      memoryKb: compiled.memoryLimitMb * 1024,
      runtimeAvailable: true,
    };
  }

  if (res.timedOut || res.signal === 'SIGXCPU') {
    return {
      ok: false,
      verdict: 'TLE',
      resultCode: HUSTOJ_RESULT_CODES.OJ_TL,
      stdout: res.stdout,
      stderr: `程序运行超过 ${compiled.timeLimitMs}ms 时间限制 (OJ_TLE)`,
      timeMs: res.timeMs,
      memoryKb: Math.round(compiled.memoryLimitMb * 512),
      runtimeAvailable: true,
    };
  }

  if (res.code !== 0) {
    const isMle =
      /MemoryError|Cannot allocate memory|JavaScript heap out of memory|std::bad_alloc|OutOfMemoryError/i.test(
        res.stderr
      ) || res.signal === 'SIGSEGV';
    if (
      /MemoryError|Cannot allocate memory|heap out of memory|std::bad_alloc|OutOfMemoryError/i.test(
        res.stderr
      )
    ) {
      return {
        ok: false,
        verdict: 'MLE',
        resultCode: HUSTOJ_RESULT_CODES.OJ_ML,
        stdout: res.stdout,
        stderr: `程序内存超出 ${compiled.memoryLimitMb}MB 限制 (OJ_MLE)\n${res.stderr}`,
        timeMs: res.timeMs,
        memoryKb: compiled.memoryLimitMb * 1024,
        runtimeAvailable: true,
      };
    }
    return {
      ok: false,
      verdict: 'RE',
      resultCode: HUSTOJ_RESULT_CODES.OJ_RE,
      stdout: res.stdout,
      stderr: res.stderr || (isMle ? '段错误 SIGSEGV (OJ_RE)' : `程序异常退出 (${res.code})`),
      timeMs: res.timeMs,
      memoryKb: 12288,
      runtimeAvailable: true,
    };
  }

  return {
    ok: true,
    verdict: 'AC',
    resultCode: HUSTOJ_RESULT_CODES.OJ_AC,
    stdout: res.stdout,
    stderr: res.stderr,
    timeMs: res.timeMs,
    memoryKb: 10240,
    runtimeAvailable: true,
  };
}

const DEFAULT_MAX_CONCURRENCY = Math.max(
  1,
  Math.min(16, Number(process.env.OJ_MAX_CONCURRENCY || 3) || 3)
);
let activeJudgeJobs = 0;
const judgeWaitQueue: Array<() => void> = [];

async function withJudgeConcurrencySlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeJudgeJobs >= DEFAULT_MAX_CONCURRENCY) {
    await new Promise<void>((resolve) => {
      judgeWaitQueue.push(resolve);
    });
  }
  activeJudgeJobs += 1;
  try {
    return await fn();
  } finally {
    activeJudgeJobs -= 1;
    const next = judgeWaitQueue.shift();
    if (next) next();
  }
}

export function getLocalOjQueueMetrics(): {
  concurrencyLimit: number;
  activeJobs: number;
  queuedJobs: number;
} {
  return {
    concurrencyLimit: DEFAULT_MAX_CONCURRENCY,
    activeJobs: activeJudgeJobs,
    queuedJobs: judgeWaitQueue.length,
  };
}

export async function runCodeInSandboxLocal(opts: {
  language: OjLanguage;
  code: string;
  stdin?: string;
  timeoutMs?: number;
  memoryLimitMb?: number;
  config?: Partial<OjProblemConfig> | null;
}): Promise<SandboxRunResult> {
  return withJudgeConcurrencySlot(async () => {
    const userCode = (opts.code ?? '').replace(/\r\n/g, '\n');
    if (!userCode.trim()) {
      return {
        ok: false,
        verdict: 'CE',
        resultCode: HUSTOJ_RESULT_CODES.OJ_CE,
        stdout: '',
        stderr: '代码内容为空，请先编写代码',
        timeMs: 0,
        memoryKb: 0,
        runtimeAvailable: true,
        judgedBy: 'local',
      };
    }

    const assembled = assembleSourceWithConfig(userCode, opts.language, opts.config);
    const safetyErr = checkCodeSafety(assembled);
    if (safetyErr) {
      return {
        ok: false,
        verdict: 'RE',
        resultCode: HUSTOJ_RESULT_CODES.OJ_RE,
        stdout: '',
        stderr: safetyErr,
        timeMs: 0,
        memoryKb: 0,
        runtimeAvailable: true,
        judgedBy: 'local',
      };
    }

    const prep = await prepareCompiledProgram({
      language: opts.language,
      sourceCode: assembled,
      timeLimitMs: Math.min(5000, Math.max(500, opts.timeoutMs ?? opts.config?.timeLimitMs ?? 2000)),
      memoryLimitMb: Math.max(32, Math.min(512, opts.memoryLimitMb ?? opts.config?.memoryLimitMb ?? 128)),
    });

    if (!prep.ok) {
      try {
        fs.rmSync(prep.tempDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      return {
        ok: false,
        verdict: prep.verdict,
        resultCode: prep.resultCode,
        stdout: '',
        stderr: prep.stderr,
        timeMs: prep.timeMs,
        memoryKb: 0,
        runtimeAvailable: prep.runtimeAvailable,
        judgedBy: 'local',
      };
    }

    try {
      const execRes = await executePreparedOnce(prep.compiled, opts.stdin || '');
      return { ...execRes, judgedBy: 'local' };
    } finally {
      try {
        fs.rmSync(prep.compiled.tempDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });
}

interface ExpectationRule {
  name: string;
  check: (code: string) => { ok: boolean; msg: string };
}

function buildRequirementsChecklist(stem: string, referenceCode: string): ExpectationRule[] {
  const combined = `${stem}\n${referenceCode}`;
  const rules: ExpectationRule[] = [];

  const defNames = Array.from(referenceCode.matchAll(/def\s+([A-Za-z_]\w*)\s*\(/g)).map(
    (m) => m[1]
  );
  if (defNames.length > 0) {
    rules.push({
      name: `函数接口校验 (${defNames.join(', ')})`,
      check: (code) => {
        const missing = defNames.filter((fn) => !new RegExp(`def\\s+${fn}\\s*\\(`).test(code));
        return missing.length === 0
          ? { ok: true, msg: `已正确定义函数 ${defNames.join(', ')}` }
          : { ok: false, msg: `缺少要求的函数定义：${missing.join(', ')}` };
      },
    });
  }

  if (/requests\.Session|HTTPAdapter|Retry/i.test(combined)) {
    rules.push({
      name: '会话复用与连接配置 (requests.Session)',
      check: (code) =>
        /requests\.Session\s*\(/.test(code)
          ? { ok: true, msg: '已使用 requests.Session() 维护会话与连接复用' }
          : { ok: false, msg: '未检测到 requests.Session() 会话对象' },
    });
  }
  if (/timeout\s*=|超时/i.test(combined)) {
    rules.push({
      name: '网络请求超时控制 (timeout)',
      check: (code) =>
        /timeout\s*=|set_page_load_timeout/.test(code)
          ? { ok: true, msg: '已显式配置 timeout 超时参数' }
          : { ok: false, msg: '建议显式设置 timeout 参数防止请求无限阻塞' },
    });
  }
  if (/sqlite3|ON CONFLICT/i.test(combined)) {
    rules.push({
      name: '参数化 SQL 与事务持久化 (sqlite3)',
      check: (code) =>
        /\?\s*,|\(\s*\?/.test(code) && /commit\s*\(/.test(code)
          ? { ok: true, msg: '已使用参数化 ? 占位符与 conn.commit() 提交事务' }
          : { ok: false, msg: '需使用参数化占位符 (?) 并调用 conn.commit() 持久化' },
    });
  }
  if (/pymongo|MongoClient|upsert\s*=\s*True/i.test(combined)) {
    rules.push({
      name: 'MongoDB 幂等写入与异常处理 (upsert)',
      check: (code) =>
        /update_one\s*\([\s\S]*upsert\s*=\s*True/.test(code)
          ? { ok: true, msg: '已配置 update_one(..., upsert=True) 实现去重写入' }
          : { ok: false, msg: '未检测到 update_one(..., upsert=True) 幂等写入写法' },
    });
  }
  if (/selenium|WebDriverWait|expected_conditions/i.test(combined)) {
    rules.push({
      name: 'Selenium 显式等待与无头配置',
      check: (code) =>
        /WebDriverWait/.test(code) && /quit\s*\(/.test(code)
          ? { ok: true, msg: '已使用 WebDriverWait 显式等待并在结束时调用 quit()' }
          : { ok: false, msg: '需结合 WebDriverWait 显式等待及 driver.quit() 释放进程' },
    });
  }
  if (/split\s*\(\s*['"]=['"]\s*,\s*1\s*\)|RequestsCookieJar/i.test(combined)) {
    rules.push({
      name: 'Cookie 安全拆分 split("=", 1)',
      check: (code) =>
        /split\s*\(\s*['"]=['"]\s*,\s*1\s*\)/.test(code)
          ? { ok: true, msg: '已使用 split("=", 1) 避免值内等号误拆' }
          : { ok: false, msg: '请使用 split("=", 1) 解析 Cookie 键值对' },
    });
  }
  if (/sha256|hexdigest/i.test(combined)) {
    rules.push({
      name: 'SHA-256 内容指纹生成与集合去重',
      check: (code) =>
        /sha256[\s\S]*hexdigest/.test(code)
          ? { ok: true, msg: '已计算 SHA-256 hex 摘要指纹' }
          : { ok: false, msg: '需使用 hashlib.sha256(...).hexdigest() 生成内容指纹' },
    });
  }
  if (/lxml|etree\.HTML|xpath/i.test(combined)) {
    rules.push({
      name: 'XPath / 正则结构抽取与清洗',
      check: (code) =>
        /xpath\s*\(|re\.findall|BeautifulSoup/.test(code) && /re\.search|re\.sub/.test(code)
          ? { ok: true, msg: '已结合结构解析与正则清洗提取字段' }
          : { ok: false, msg: '需使用解析器定位并结合正则清洗字段' },
    });
  }
  if (/try\s*:[\s\S]*except|finally\s*:/.test(referenceCode)) {
    rules.push({
      name: '异常捕获与资源释放保障 (try / finally)',
      check: (code) =>
        /try\s*:/.test(code) && (/except\b/.test(code) || /finally\s*:/.test(code))
          ? { ok: true, msg: '具备异常捕获与连接资源回收逻辑' }
          : { ok: false, msg: '建议补充 try...except / finally 保证连接关闭与容错' },
    });
  }

  if (rules.length < 3) {
    rules.push({
      name: '有效逻辑与返回值完整性',
      check: (code) => {
        const stripped = code
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#') && !l.startsWith('//') && l !== 'pass');
        const hasLogic =
          stripped.length >= 3 &&
          /\breturn\b|\bprintf?\b|println|console\.log|cout\s*<</.test(code);
        return hasLogic
          ? { ok: true, msg: '函数主体包含有效控制流与返回/输出语句' }
          : { ok: false, msg: '代码主体尚未完整实现（缺少 return / 输出或逻辑过短）' };
      },
    });
  }

  return rules;
}

const PYTHON_FALLBACK_HARNESS = String.raw`
import ast, json, os, sys, tempfile, types
from unittest.mock import MagicMock

USER_FILE = sys.argv[1]
user_src = open(USER_FILE, "r", encoding="utf-8").read()

try:
    user_tree = ast.parse(user_src)
except SyntaxError as e:
    print(json.dumps({"compileError": f"第 {e.lineno} 行语法错误: {e.msg}"}, ensure_ascii=False))
    sys.exit(0)

for mod_name in ["requests", "requests.adapters", "requests.cookies", "urllib3", "urllib3.util", "urllib3.util.retry",
                 "bs4", "lxml", "lxml.etree", "selenium", "selenium.webdriver", "selenium.webdriver.chrome",
                 "selenium.webdriver.chrome.options", "selenium.webdriver.common", "selenium.webdriver.common.by",
                 "selenium.webdriver.support", "selenium.webdriver.support.expected_conditions",
                 "selenium.webdriver.support.ui", "pymongo", "pymongo.errors", "pymysql"]:
    if mod_name not in sys.modules:
        try:
            __import__(mod_name)
        except Exception:
            m = types.ModuleType(mod_name)
            m.__dict__.update({"Session": MagicMock, "HTTPAdapter": MagicMock, "Retry": MagicMock,
                               "BeautifulSoup": MagicMock, "etree": MagicMock(), "MongoClient": MagicMock,
                               "PyMongoError": Exception, "RequestException": Exception,
                               "RequestsCookieJar": dict})
            sys.modules[mod_name] = m

user_ns = {"__name__": "user_solution"}
try:
    exec(compile(user_tree, USER_FILE, "exec"), user_ns)
except Exception as e:
    print(json.dumps({"runtimeError": f"{type(e).__name__}: {e}"}, ensure_ascii=False))
    sys.exit(0)

results = []

if "parse_product_table" in user_ns and callable(user_ns["parse_product_table"]):
    fn = user_ns["parse_product_table"]
    try:
        r_empty = fn("")
        ok1 = isinstance(r_empty, list) and len(r_empty) == 0
        results.append({"name": "测试点 1 (1.in)：空 HTML 边界输入", "passed": ok1,
                        "message": "空输入安全返回 [] (OJ_AC)" if ok1 else f"期望 []，实际 {r_empty!r}"})
    except Exception as e:
        results.append({"name": "测试点 1 (1.in)：空 HTML 边界输入", "passed": False, "message": str(e)})
    try:
        sample_html = "<table id='products'><tr><th>编号</th><th>名称</th><th>价格</th></tr><tr><td>SKU-1024</td><td>Python\n  爬虫\t实战</td><td>￥ 299.50 元</td></tr><tr><td>BAD</td><td>缺列</td></tr></table>"
        r_ok = fn(sample_html)
        ok2 = (isinstance(r_ok, list) and len(r_ok) == 1 and r_ok[0].get("sku") == "SKU-1024"
               and r_ok[0].get("name") == "Python 爬虫 实战" and abs(float(r_ok[0].get("price", 0)) - 299.5) < 1e-6)
        results.append({"name": "测试点 2 (2.in)：商品表格抽取与价格清洗", "passed": ok2,
                        "message": "正确跳过表头并清洗名称与价格 (OJ_AC)" if ok2 else f"输出不匹配: {r_ok!r}"})
    except Exception as e:
        results.append({"name": "测试点 2 (2.in)：商品表格抽取与价格清洗", "passed": False, "message": str(e)})

if "merge_posts_and_comments" in user_ns and callable(user_ns["merge_posts_and_comments"]):
    fn = user_ns["merge_posts_and_comments"]
    try:
        posts = [{"id": 1, "title": "  标题A \n", "body": "内容  A"}, {"id": 1, "title": "重复", "body": "x"}, {"id": 2, "title": "标题B", "body": "内容B"}]
        comments = [{"id": 10, "postId": 1, "body": " c1 "}, {"id": 11, "postId": 1, "body": "c2"}, {"id": 12, "postId": 1, "body": "c3"}]
        out = fn(posts, comments)
        ok = isinstance(out, list) and len(out) == 2 and out[0]["comment_count"] == 3 and len(out[0].get("sample_comments", [])) == 2 and len(str(out[0].get("content_hash", ""))) == 64
        results.append({"name": "测试点 (O(N+M) 聚合与 SHA-256 指纹)", "passed": ok,
                        "message": "去重、评论计数与 64 位 SHA-256 摘要校验通过 (OJ_AC)" if ok else f"输出有误: {out!r}"})
    except Exception as e:
        results.append({"name": "测试点 (O(N+M) 聚合与 SHA-256 指纹)", "passed": False, "message": str(e)})

if "save_articles_sqlite" in user_ns and callable(user_ns["save_articles_sqlite"]):
    fn = user_ns["save_articles_sqlite"]
    try:
        import sqlite3
        db_file = os.path.join(tempfile.gettempdir(), f"test_art_{os.getpid()}.db")
        fn([{"article_id": 101, "title": "v1", "author": "A", "tags": ["py"]}], db_file)
        fn([{"article_id": 101, "title": "v2", "author": "B", "tags": ["py", "sql"]}], db_file)
        c = sqlite3.connect(db_file)
        rows = c.execute("SELECT article_id, title, author FROM articles").fetchall()
        c.close()
        ok = len(rows) == 1 and rows[0][1] == "v2" and rows[0][2] == "B"
        results.append({"name": "测试点 (SQLite ON CONFLICT 幂等写入)", "passed": ok,
                        "message": "重复主键成功幂等覆盖更新 (OJ_AC)" if ok else f"查询行不匹配: {rows!r}"})
    except Exception as e:
        results.append({"name": "测试点 (SQLite ON CONFLICT 幂等写入)", "passed": False, "message": str(e)})

if "save_cookie_header_to_file" in user_ns and callable(user_ns["save_cookie_header_to_file"]):
    fn_save = user_ns["save_cookie_header_to_file"]
    try:
        ck_path = os.path.join(tempfile.gettempdir(), f"ck_{os.getpid()}.json")
        fn_save("sid=abc==123; token=xyz", "example.com", ck_path)
        saved = json.loads(open(ck_path, "r", encoding="utf-8").read())
        sid_item = next((x for x in saved if x.get("name") == "sid"), None)
        ok = sid_item is not None and sid_item.get("value") == "abc==123"
        results.append({"name": "测试点 (含 '=' Cookie 字符串保留完整值)", "passed": ok,
                        "message": "sid='abc==123' 解析无误 (OJ_AC)" if ok else f"Cookie 解析错误: {saved!r}"})
    except Exception as e:
        results.append({"name": "测试点 (含 '=' Cookie 字符串保留完整值)", "passed": False, "message": str(e)})

print(json.dumps({"results": results}, ensure_ascii=False))
`;

export interface OjJudgeResultPayload {
  verdict: OjVerdict;
  resultCode: number;
  passRate: number;
  score: number;
  maxScore: number;
  passCount: number;
  totalCount: number;
  timeMs: number;
  memoryKb: number;
  testResults: OjTestCaseResult[];
  feedback: string;
  judgedBy?: 'kaoshibao-oj' | 'local';
}

export async function judgeProgrammingSubmissionLocal(opts: {
  stem: string;
  referenceAnswer: string;
  userCode: string;
  language: OjLanguage;
  maxScore?: number;
  config?: Partial<OjProblemConfig> | null;
}): Promise<OjJudgeResultPayload> {
  return withJudgeConcurrencySlot(async () => {
    const res = await judgeProgrammingSubmissionLocalInner(opts);
    return { ...res, judgedBy: 'local' };
  });
}

async function judgeProgrammingSubmissionLocalInner(opts: {
  stem: string;
  referenceAnswer: string;
  userCode: string;
  language: OjLanguage;
  maxScore?: number;
  config?: Partial<OjProblemConfig> | null;
}): Promise<OjJudgeResultPayload> {
  const maxScore = Math.max(1, opts.maxScore ?? 10);
  const rawUserCode = (opts.userCode ?? '').replace(/\r\n/g, '\n');

  if (!rawUserCode.trim()) {
    return {
      verdict: 'CE',
      resultCode: HUSTOJ_RESULT_CODES.OJ_CE,
      passRate: 0,
      score: 0,
      maxScore,
      passCount: 0,
      totalCount: 1,
      timeMs: 0,
      memoryKb: 0,
      testResults: [
        {
          index: 1,
          name: '代码完整性检查',
          status: 'CE',
          resultCode: HUSTOJ_RESULT_CODES.OJ_CE,
          passed: false,
          score: 0,
          maxScore,
          timeMs: 0,
          message: '提交代码为空',
        },
      ],
      feedback: '请先输入实现代码后再提交评测',
    };
  }

  const assembled = assembleSourceWithConfig(rawUserCode, opts.language, opts.config);
  const safetyErr = checkCodeSafety(assembled);
  if (safetyErr) {
    return {
      verdict: 'RE',
      resultCode: HUSTOJ_RESULT_CODES.OJ_RE,
      passRate: 0,
      score: 0,
      maxScore,
      passCount: 0,
      totalCount: 1,
      timeMs: 0,
      memoryKb: 0,
      testResults: [
        {
          index: 1,
          name: '沙箱安全检查',
          status: 'RE',
          resultCode: HUSTOJ_RESULT_CODES.OJ_RE,
          passed: false,
          score: 0,
          maxScore,
          timeMs: 0,
          message: safetyErr,
        },
      ],
      feedback: safetyErr,
    };
  }

  const testCases = (opts.config?.testCases || []).filter((tc) => tc && (tc.input !== undefined || tc.output !== undefined));
  const judgeMode = opts.config?.judgeMode === 'acm' ? 'acm' : 'oi';
  const timeLimitMs = Math.min(5000, Math.max(500, opts.config?.timeLimitMs ?? 2000));
  const memoryLimitMb = Math.max(32, Math.min(512, opts.config?.memoryLimitMb ?? 128));

  // Mode 1: HUSTOJ Standard `.in` / `.out` + `compare_zoj` multi-testpoint judging
  if (testCases.length > 0) {
    const prep = await prepareCompiledProgram({
      language: opts.language,
      sourceCode: assembled,
      timeLimitMs,
      memoryLimitMb,
    });

    if (!prep.ok) {
      try {
        fs.rmSync(prep.tempDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      return {
        verdict: prep.verdict,
        resultCode: prep.resultCode,
        passRate: 0,
        score: 0,
        maxScore,
        passCount: 0,
        totalCount: testCases.length,
        timeMs: prep.timeMs,
        memoryKb: 0,
        testResults: [
          {
            index: 1,
            name: '编译检查 (compile)',
            status: prep.verdict,
            resultCode: prep.resultCode,
            passed: false,
            score: 0,
            maxScore,
            timeMs: prep.timeMs,
            message: prep.stderr,
          },
        ],
        feedback: `编译错误 (${prep.verdict})：${prep.stderr.split('\n')[0]}`,
      };
    }

    const testResults: OjTestCaseResult[] = [];
    let passCount = 0;
    let totalTimeMs = 0;
    let peakMemKb = 0;
    let firstFatalStatus: OjVerdict | null = null;
    const perCaseScore = Number((maxScore / testCases.length).toFixed(2));

    try {
      for (let i = 0; i < testCases.length; i += 1) {
        const tc = testCases[i];
        const execRes = await executePreparedOnce(prep.compiled, tc.input || '');
        totalTimeMs += execRes.timeMs;
        peakMemKb = Math.max(peakMemKb, execRes.memoryKb);

        const ptMax =
          tc.score !== undefined
            ? tc.score
            : i === testCases.length - 1
              ? Number((maxScore - perCaseScore * (testCases.length - 1)).toFixed(2))
              : perCaseScore;

        if (!execRes.ok) {
          if (!firstFatalStatus) firstFatalStatus = execRes.verdict;
          testResults.push({
            index: i + 1,
            name: tc.name || `${i + 1}.in`,
            status: execRes.verdict,
            resultCode: execRes.resultCode,
            passed: false,
            score: 0,
            maxScore: ptMax,
            timeMs: execRes.timeMs,
            memoryKb: execRes.memoryKb,
            message: execRes.stderr,
          });
          if (judgeMode === 'acm') break;
          continue;
        }

        const cmp = compareZoj(tc.output || '', execRes.stdout);
        const passed = cmp.status === 'AC';
        if (passed) passCount += 1;
        else if (!firstFatalStatus) firstFatalStatus = cmp.status;

        testResults.push({
          index: i + 1,
          name: tc.name || `${i + 1}.in`,
          status: cmp.status,
          resultCode: cmp.resultCode,
          passed,
          score: passed ? ptMax : 0,
          maxScore: ptMax,
          timeMs: execRes.timeMs,
          memoryKb: execRes.memoryKb,
          message: cmp.detail,
        });

        if (!passed && judgeMode === 'acm') break;
      }
    } finally {
      try {
        fs.rmSync(prep.compiled.tempDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }

    const passRate = Number((passCount / testCases.length).toFixed(4));
    const finalVerdict: OjVerdict =
      passCount === testCases.length
        ? 'AC'
        : passCount > 0 && judgeMode === 'oi'
          ? 'PC'
          : firstFatalStatus || 'WA';

    const earnedScore =
      passCount === testCases.length
        ? maxScore
        : judgeMode === 'acm'
          ? 0
          : Number(testResults.reduce((s, r) => s + r.score, 0).toFixed(1));

    const feedback =
      finalVerdict === 'AC'
        ? `答案正确 (OJ_AC)：全部 ${testCases.length} 组 .in/.out 测试数据通过`
        : finalVerdict === 'PC'
          ? `部分正确 (OJ_PC)：通过 ${passCount} / ${testCases.length} 个测试点 (pass_rate=${Math.round(passRate * 100)}%)`
          : `${OJ_VERDICT_LABELS[finalVerdict]} (${finalVerdict})：通过 ${passCount} / ${testCases.length} 个测试点`;

    return {
      verdict: finalVerdict,
      resultCode: VERDICT_TO_HUSTOJ_CODE[finalVerdict],
      passRate,
      score: earnedScore,
      maxScore,
      passCount,
      totalCount: testCases.length,
      timeMs: totalTimeMs,
      memoryKb: peakMemKb || 10240,
      testResults,
      feedback,
    };
  }

  // Mode 2: AST + Mock/Functional Sandbox Harness for imported PDF/Word questions without .in/.out pairs
  const refCode = stripMarkdownCodeFence(opts.referenceAnswer || '');
  const startedAt = Date.now();
  const checklist = buildRequirementsChecklist(opts.stem, refCode);
  const testResults: OjTestCaseResult[] = [];
  let runtimeHarnessTimedOut = false;
  let compileErrorMsg = '';
  let runtimeErrorMsg = '';
  const dynamicFunctionalCases: Array<{ name: string; passed: boolean; message: string }> = [];

  if (opts.language === 'python3') {
    const pyBin = await resolveBinary(['python3', 'python']);
    if (pyBin) {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prismq-judge-'));
      try {
        const userFile = path.join(tempDir, 'user_code.py');
        const harnessFile = path.join(tempDir, 'harness.py');
        fs.writeFileSync(userFile, assembled, 'utf8');
        fs.writeFileSync(harnessFile, PYTHON_FALLBACK_HARNESS, 'utf8');

        const res = await spawnOnce(pyBin, ['-I', '-B', harnessFile, userFile], {
          cwd: tempDir,
          stdin: '',
          timeoutMs: 3500,
          env: {
            PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
            HOME: tempDir,
            PYTHONIOENCODING: 'utf-8',
            PYTHONDONTWRITEBYTECODE: '1',
          },
        });

        if (res.timedOut) {
          runtimeHarnessTimedOut = true;
        } else if (res.stdout.trim()) {
          const lastLine = res.stdout.trim().split('\n').pop() || res.stdout.trim();
          try {
            const parsed = JSON.parse(lastLine) as {
              compileError?: string;
              runtimeError?: string;
              results?: Array<{ name: string; passed: boolean; message: string }>;
            };
            if (parsed.compileError) compileErrorMsg = parsed.compileError;
            if (parsed.runtimeError) runtimeErrorMsg = parsed.runtimeError;
            if (Array.isArray(parsed.results)) {
              dynamicFunctionalCases.push(...parsed.results);
            }
          } catch {
            // ignore non-json prints
          }
        }
      } finally {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    }
  } else {
    const prep = await prepareCompiledProgram({
      language: opts.language,
      sourceCode: assembled,
      timeLimitMs,
      memoryLimitMb,
    });
    if (!prep.ok) compileErrorMsg = prep.stderr;
    try {
      fs.rmSync(prep.ok ? prep.compiled.tempDir : prep.tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  const totalTimeMs = Math.max(8, Date.now() - startedAt);

  if (runtimeHarnessTimedOut) {
    return {
      verdict: 'TLE',
      resultCode: HUSTOJ_RESULT_CODES.OJ_TL,
      passRate: 0,
      score: 0,
      maxScore,
      passCount: 0,
      totalCount: checklist.length,
      timeMs: totalTimeMs,
      memoryKb: 16384,
      testResults: [
        {
          index: 1,
          name: '沙箱超时检测',
          status: 'TLE',
          resultCode: HUSTOJ_RESULT_CODES.OJ_TL,
          passed: false,
          score: 0,
          maxScore,
          timeMs: totalTimeMs,
          message: '程序执行超时 (OJ_TLE)',
        },
      ],
      feedback: '运行超时 (OJ_TLE)：请检查循环终止条件与超时配置',
    };
  }

  if (compileErrorMsg) {
    return {
      verdict: 'CE',
      resultCode: HUSTOJ_RESULT_CODES.OJ_CE,
      passRate: 0,
      score: 0,
      maxScore,
      passCount: 0,
      totalCount: Math.max(1, checklist.length),
      timeMs: totalTimeMs,
      memoryKb: 8192,
      testResults: [
        {
          index: 1,
          name: '语法与编译校验',
          status: 'CE',
          resultCode: HUSTOJ_RESULT_CODES.OJ_CE,
          passed: false,
          score: 0,
          maxScore,
          timeMs: totalTimeMs,
          message: compileErrorMsg,
        },
      ],
      feedback: `编译/语法错误 (OJ_CE)：${compileErrorMsg}`,
    };
  }

  if (runtimeErrorMsg) {
    return {
      verdict: 'RE',
      resultCode: HUSTOJ_RESULT_CODES.OJ_RE,
      passRate: 0,
      score: 0,
      maxScore,
      passCount: 0,
      totalCount: Math.max(1, checklist.length),
      timeMs: totalTimeMs,
      memoryKb: 12288,
      testResults: [
        {
          index: 1,
          name: '模块加载与运行时检查',
          status: 'RE',
          resultCode: HUSTOJ_RESULT_CODES.OJ_RE,
          passed: false,
          score: 0,
          maxScore,
          timeMs: totalTimeMs,
          message: runtimeErrorMsg,
        },
      ],
      feedback: `运行时异常 (OJ_RE)：${runtimeErrorMsg}`,
    };
  }

  const combinedCases = [
    ...dynamicFunctionalCases,
    ...checklist.map((r) => {
      const res = r.check(assembled);
      return { name: r.name, passed: res.ok, message: res.msg };
    }),
  ];

  const totalCount = combinedCases.length;
  const perPointScore = Number((maxScore / Math.max(1, totalCount)).toFixed(2));
  let passCount = 0;

  combinedCases.forEach((c, idx) => {
    if (c.passed) passCount += 1;
    const isLast = idx === combinedCases.length - 1;
    const ptMax = isLast
      ? Number((maxScore - perPointScore * (totalCount - 1)).toFixed(2))
      : perPointScore;
    testResults.push({
      index: idx + 1,
      name: c.name,
      status: c.passed ? 'AC' : 'WA',
      resultCode: c.passed ? HUSTOJ_RESULT_CODES.OJ_AC : HUSTOJ_RESULT_CODES.OJ_WA,
      passed: c.passed,
      score: c.passed ? ptMax : 0,
      maxScore: ptMax,
      timeMs: Math.max(2, Math.round(totalTimeMs / totalCount)),
      memoryKb: 12288,
      message: c.message,
    });
  });

  const passRate = Number((passCount / Math.max(1, totalCount)).toFixed(4));
  const earnedScore =
    passCount === totalCount
      ? maxScore
      : Number(testResults.reduce((sum, t) => sum + t.score, 0).toFixed(1));
  const verdict: OjVerdict = passCount === totalCount ? 'AC' : passCount > 0 ? 'PC' : 'WA';

  return {
    verdict,
    resultCode: VERDICT_TO_HUSTOJ_CODE[verdict],
    passRate,
    score: earnedScore,
    maxScore,
    passCount,
    totalCount,
    timeMs: totalTimeMs,
    memoryKb: 14336,
    testResults,
    feedback:
      verdict === 'AC'
        ? `答案正确 (OJ_AC)：通过全部 ${totalCount} 个测试点`
        : verdict === 'PC'
          ? `部分正确 (OJ_PC)：通过 ${passCount} / ${totalCount} 个测试点`
          : `答案错误 (OJ_WA)：通过 0 / ${totalCount} 个测试点`,
  };
}

let ojRemoteTestOverride: {
  url: string | null;
  token?: string;
  fallbackLocal?: boolean;
} | null = null;

export function setOjRemoteForTesting(
  override: { url: string | null; token?: string; fallbackLocal?: boolean } | null
): void {
  ojRemoteTestOverride = override;
}

export function getOjRemoteConfig(): {
  enabled: boolean;
  url: string;
  token: string;
  fallbackLocal: boolean;
} {
  if (ojRemoteTestOverride) {
    const url = (ojRemoteTestOverride.url || '').trim().replace(/\/+$/, '');
    return {
      enabled: Boolean(url),
      url,
      token: (ojRemoteTestOverride.token || '').trim(),
      fallbackLocal: ojRemoteTestOverride.fallbackLocal !== false,
    };
  }
  const url = (
    process.env.OJ_JUDGE_URL ||
    (process.env.NODE_ENV === 'production' ? 'http://oj:3080' : '')
  )
    .trim()
    .replace(/\/+$/, '');
  const token = (process.env.OJ_JUDGE_TOKEN || '').trim();
  const remoteFlag = String(process.env.OJ_REMOTE_ENABLED ?? '').trim().toLowerCase();
  const enabled = remoteFlag === 'false' ? false : Boolean(url);
  const fallbackLocal = String(process.env.OJ_FALLBACK_LOCAL ?? 'true').trim().toLowerCase() !== 'false';
  return { enabled, url, token, fallbackLocal };
}

export async function getOjEngineStatus(): Promise<OjEngineStatus> {
  const cfg = getOjRemoteConfig();
  if (cfg.enabled) {
    const startedAt = Date.now();
    try {
      const resp = await fetch(`${cfg.url}/health`, {
        signal: AbortSignal.timeout(1500),
      });
      const latencyMs = Math.max(1, Date.now() - startedAt);
      if (resp.ok) {
        const data = (await resp.json()) as Partial<{
          service: string;
          version: string;
          concurrencyLimit: number;
          activeJobs: number;
          queuedJobs: number;
          runtimes: Partial<Record<OjLanguage, OjRuntimeInfo>>;
        }>;
        return {
          mode: 'remote',
          remoteConfigured: true,
          remoteOnline: true,
          remoteUrl: cfg.url,
          service: data.service || 'kaoshibao-oj',
          version: data.version || '1.0.0',
          concurrencyLimit: Number(data.concurrencyLimit ?? DEFAULT_MAX_CONCURRENCY),
          activeJobs: Number(data.activeJobs ?? 0),
          queuedJobs: Number(data.queuedJobs ?? 0),
          latencyMs,
          runtimes: data.runtimes || {},
        };
      }
    } catch {
      // remote offline
    }

    const fallbackRuntimes = cfg.fallbackLocal ? await detectLocalOjRuntimes() : {};
    const queue = getLocalOjQueueMetrics();
    return {
      mode: 'remote',
      remoteConfigured: true,
      remoteOnline: false,
      remoteUrl: cfg.url,
      service: 'kaoshibao-oj',
      version: '',
      concurrencyLimit: queue.concurrencyLimit,
      activeJobs: queue.activeJobs,
      queuedJobs: queue.queuedJobs,
      latencyMs: 0,
      runtimes: fallbackRuntimes,
    };
  }

  const [runtimes, queue] = await Promise.all([
    detectLocalOjRuntimes(),
    Promise.resolve(getLocalOjQueueMetrics()),
  ]);
  return {
    mode: 'local',
    remoteConfigured: false,
    remoteOnline: false,
    remoteUrl: '',
    service: 'local-fallback',
    version: '1.0.0',
    concurrencyLimit: queue.concurrencyLimit,
    activeJobs: queue.activeJobs,
    queuedJobs: queue.queuedJobs,
    latencyMs: 0,
    runtimes,
  };
}

export async function runCodeInSandbox(opts: {
  language: OjLanguage;
  code: string;
  stdin?: string;
  timeoutMs?: number;
  memoryLimitMb?: number;
  config?: Partial<OjProblemConfig> | null;
}): Promise<SandboxRunResult> {
  const cfg = getOjRemoteConfig();
  if (!cfg.enabled) {
    return runCodeInSandboxLocal(opts);
  }

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (cfg.token) headers['x-oj-token'] = cfg.token;

    const resp = await fetch(`${cfg.url}/v1/run`, {
      method: 'POST',
      headers,
      body: JSON.stringify(opts),
      signal: AbortSignal.timeout(25000),
    });

    if (resp.status === 401 || resp.status === 403 || resp.status === 413) {
      const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
      return {
        ok: false,
        verdict: 'RE',
        resultCode: HUSTOJ_RESULT_CODES.OJ_RE,
        stdout: '',
        stderr: `kaoshibao-oj 鉴权/请求拒绝 (${resp.status})：${errBody.error || resp.statusText}`,
        timeMs: 0,
        memoryKb: 0,
        runtimeAvailable: false,
        judgedBy: 'kaoshibao-oj',
      };
    }

    if (resp.ok) {
      const data = (await resp.json()) as SandboxRunResult;
      return { ...data, judgedBy: 'kaoshibao-oj' };
    }
  } catch {
    // fallback if enabled and local runtime available
  }

  if (cfg.fallbackLocal) {
    const localRuntimes = await detectLocalOjRuntimes();
    if (localRuntimes[opts.language]?.available) {
      return runCodeInSandboxLocal(opts);
    }
  }

  return {
    ok: false,
    verdict: 'RE',
    resultCode: HUSTOJ_RESULT_CODES.OJ_RE,
    stdout: '',
    stderr: '独立判题沙箱 kaoshibao-oj 暂时离线，请稍后重试',
    timeMs: 0,
    memoryKb: 0,
    runtimeAvailable: false,
    judgedBy: 'kaoshibao-oj',
  };
}

export async function judgeProgrammingSubmission(opts: {
  stem: string;
  referenceAnswer: string;
  userCode: string;
  language: OjLanguage;
  maxScore?: number;
  config?: Partial<OjProblemConfig> | null;
}): Promise<OjJudgeResultPayload> {
  const cfg = getOjRemoteConfig();
  if (!cfg.enabled) {
    return judgeProgrammingSubmissionLocal(opts);
  }

  const maxScore = Math.max(1, opts.maxScore ?? 10);

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (cfg.token) headers['x-oj-token'] = cfg.token;

    const resp = await fetch(`${cfg.url}/v1/judge`, {
      method: 'POST',
      headers,
      body: JSON.stringify(opts),
      signal: AbortSignal.timeout(25000),
    });

    if (resp.status === 401 || resp.status === 403 || resp.status === 413) {
      const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
      const msg = `kaoshibao-oj 鉴权/请求拒绝 (${resp.status})：${errBody.error || resp.statusText}`;
      return {
        verdict: 'RE',
        resultCode: HUSTOJ_RESULT_CODES.OJ_RE,
        passRate: 0,
        score: 0,
        maxScore,
        passCount: 0,
        totalCount: 1,
        timeMs: 0,
        memoryKb: 0,
        testResults: [
          {
            index: 1,
            name: '判题引擎鉴权校验',
            status: 'RE',
            resultCode: HUSTOJ_RESULT_CODES.OJ_RE,
            passed: false,
            score: 0,
            maxScore,
            timeMs: 0,
            message: msg,
          },
        ],
        feedback: msg,
        judgedBy: 'kaoshibao-oj',
      };
    }

    if (resp.ok) {
      const data = (await resp.json()) as OjJudgeResultPayload;
      return { ...data, judgedBy: 'kaoshibao-oj' };
    }
  } catch {
    // fallback if enabled and local runtime available
  }

  if (cfg.fallbackLocal) {
    const localRuntimes = await detectLocalOjRuntimes();
    if (localRuntimes[opts.language]?.available) {
      return judgeProgrammingSubmissionLocal(opts);
    }
  }

  return {
    verdict: 'RE',
    resultCode: HUSTOJ_RESULT_CODES.OJ_RE,
    passRate: 0,
    score: 0,
    maxScore,
    passCount: 0,
    totalCount: 1,
    timeMs: 0,
    memoryKb: 0,
    testResults: [
      {
        index: 1,
        name: '远程沙箱连接检查',
        status: 'RE',
        resultCode: HUSTOJ_RESULT_CODES.OJ_RE,
        passed: false,
        score: 0,
        maxScore,
        timeMs: 0,
        message: '独立判题沙箱 kaoshibao-oj 暂时离线，请稍后重试',
      },
    ],
    feedback: '独立判题沙箱 kaoshibao-oj 暂时离线，请稍后重试',
    judgedBy: 'kaoshibao-oj',
  };
}

export interface ParsedFpsProblem {
  title: string;
  stem: string;
  answer: string;
  explanation: string;
  config: Omit<OjProblemConfig, 'questionId'>;
}

function unwrapCdataAndEntities(raw: string): string {
  let s = (raw ?? '').trim();
  const cdata = s.match(/^<!\[CDATA\[([\s\S]*)\]\]>$/);
  if (cdata) s = cdata[1];
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function extractXmlTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m ? unwrapCdataAndEntities(m[1]) : '';
}

function mapFpsLanguageAttr(rawAttr: string): OjLanguage {
  const s = rawAttr.trim().toLowerCase();
  if (s.includes('java') && !s.includes('script')) return 'java';
  if (s.includes('c++') || s === 'cpp') return 'cpp';
  if (s === 'c') return 'c';
  if (s.includes('typescript') || s === 'ts') return 'typescript';
  if (s.includes('js') || s.includes('node')) return 'javascript';
  return 'python3';
}

function extractLangCodeMap(block: string, tag: string): Partial<Record<OjLanguage, string>> {
  const map: Partial<Record<OjLanguage, string>> = {};
  const re = new RegExp(`<${tag}(?:\\s+language\\s*=\\s*["']([^"']*)["'])?[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) {
    const lang = mapFpsLanguageAttr(m[1] || 'python3');
    const code = unwrapCdataAndEntities(m[2]);
    if (code) map[lang] = code;
  }
  return map;
}

function stripBasicHtml(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Parse HUSTOJ Free Problem Set (`<fps><item>...</item></fps>`) XML into Question + OjProblemConfig
 */
export function parseHustojFpsXml(xmlText: string): ParsedFpsProblem[] {
  const items: ParsedFpsProblem[] = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;

  while ((m = itemRe.exec(xmlText || '')) !== null) {
    const block = m[1];
    const title = stripBasicHtml(extractXmlTag(block, 'title')) || 'HUSTOJ 导入编程题';
    const timeLimitRaw = Number(extractXmlTag(block, 'time_limit') || 2);
    const timeLimitMs = timeLimitRaw > 50 ? Math.round(timeLimitRaw) : Math.max(1000, Math.round(timeLimitRaw * 1000));
    const memoryLimitMb = Math.max(32, Math.round(Number(extractXmlTag(block, 'memory_limit') || 128)));

    const desc = stripBasicHtml(extractXmlTag(block, 'description'));
    const inputDesc = stripBasicHtml(extractXmlTag(block, 'input'));
    const outputDesc = stripBasicHtml(extractXmlTag(block, 'output'));
    const sampleInput = extractXmlTag(block, 'sample_input');
    const sampleOutput = extractXmlTag(block, 'sample_output');
    const hint = stripBasicHtml(extractXmlTag(block, 'hint'));

    const prependCode = extractLangCodeMap(block, 'prepend');
    const templateCode = extractLangCodeMap(block, 'template');
    const appendCode = extractLangCodeMap(block, 'append');
    const solutionMap = extractLangCodeMap(block, 'solution');

    const inputs: string[] = [];
    const outputs: string[] = [];
    const inRe = /<test_input\b[^>]*>([\s\S]*?)<\/test_input>/gi;
    const outRe = /<test_output\b[^>]*>([\s\S]*?)<\/test_output>/gi;
    let im: RegExpExecArray | null;
    while ((im = inRe.exec(block)) !== null) inputs.push(unwrapCdataAndEntities(im[1]));
    while ((im = outRe.exec(block)) !== null) outputs.push(unwrapCdataAndEntities(im[1]));

    const testCases: OjTestPair[] = [];
    const tcCount = Math.min(inputs.length, outputs.length);
    for (let i = 0; i < tcCount; i += 1) {
      testCases.push({ name: `${i + 1}.in`, input: inputs[i], output: outputs[i] });
    }
    if (testCases.length === 0 && (sampleInput || sampleOutput)) {
      testCases.push({ name: 'sample.in', input: sampleInput, output: sampleOutput });
    }

    const stemParts: string[] = [`程序设计题：${title}`];
    if (desc) stemParts.push(desc);
    if (inputDesc) stemParts.push(`【输入格式】\n${inputDesc}`);
    if (outputDesc) stemParts.push(`【输出格式】\n${outputDesc}`);
    if (sampleInput) stemParts.push(`【样例输入】\n\`\`\`text\n${sampleInput}\n\`\`\``);
    if (sampleOutput) stemParts.push(`【样例输出】\n\`\`\`text\n${sampleOutput}\n\`\`\``);

    const firstSolLang = (Object.keys(solutionMap)[0] as OjLanguage | undefined) || 'python3';
    const solCode = solutionMap[firstSolLang] || '';
    const answer = solCode
      ? `\`\`\`${firstSolLang === 'python3' ? 'python' : firstSolLang}\n${solCode}\n\`\`\``
      : sampleOutput || '已配置 HUSTOJ `.in/.out` 测试点评测';

    items.push({
      title,
      stem: stemParts.join('\n\n'),
      answer,
      explanation: hint || '题目来自 HUSTOJ FPS 标准 XML 题库包，支持在线编译与 `.in/.out` 测试点判分。',
      config: {
        timeLimitMs,
        memoryLimitMb,
        judgeMode: 'oi',
        sampleInput,
        sampleOutput,
        prependCode,
        templateCode,
        appendCode,
        testCases,
      },
    });
  }

  return items;
}
