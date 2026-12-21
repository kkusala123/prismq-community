package oj

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const pythonFallbackHarness = `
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
`

var (
	javaPubClassRe = regexp.MustCompile(`public\s+class\s+([A-Za-z_$][\w$]*)`)
	javaMainClassRe = regexp.MustCompile(`(?s)class\s+([A-Za-z_$][\w$]*).*?public\s+static\s+void\s+main\s*\(`)
	mleStderrRe    = regexp.MustCompile(`(?i)MemoryError|Cannot allocate memory|heap out of memory|std::bad_alloc|OutOfMemoryError`)
	pyDefNameRe    = regexp.MustCompile(`def\s+([A-Za-z_]\w*)\s*\(`)
	reSession      = regexp.MustCompile(`(?i)requests\.Session|HTTPAdapter|Retry`)
	reSessionCall  = regexp.MustCompile(`requests\.Session\s*\(`)
	reTimeout      = regexp.MustCompile(`(?i)timeout\s*=|超时`)
	reTimeoutCall  = regexp.MustCompile(`timeout\s*=|set_page_load_timeout`)
	reSqlite       = regexp.MustCompile(`(?i)sqlite3|ON CONFLICT`)
	reSqliteParam  = regexp.MustCompile(`\?\s*,|\(\s*\?`)
	reCommitCall   = regexp.MustCompile(`commit\s*\(`)
	reMongo        = regexp.MustCompile(`(?i)pymongo|MongoClient|upsert\s*=\s*True`)
	reMongoUpsert  = regexp.MustCompile(`(?s)update_one\s*\(.*?upsert\s*=\s*True`)
	reSelenium     = regexp.MustCompile(`(?i)selenium|WebDriverWait|expected_conditions`)
	reWaitCall     = regexp.MustCompile(`WebDriverWait`)
	reQuitCall     = regexp.MustCompile(`quit\s*\(`)
	reCookie       = regexp.MustCompile(`(?i)split\s*\(\s*['"]=['"]\s*,\s*1\s*\)|RequestsCookieJar`)
	reCookieCall   = regexp.MustCompile(`split\s*\(\s*['"]=['"]\s*,\s*1\s*\)`)
	reSha          = regexp.MustCompile(`(?i)sha256|hexdigest`)
	reShaCall      = regexp.MustCompile(`(?s)sha256.*?hexdigest`)
	reLxml         = regexp.MustCompile(`(?i)lxml|etree\.HTML|xpath`)
	reLxmlParse    = regexp.MustCompile(`xpath\s*\(|re\.findall|BeautifulSoup`)
	reLxmlSub      = regexp.MustCompile(`re\.search|re\.sub`)
	reTryRef       = regexp.MustCompile(`(?s)try\s*:.*?except|finally\s*:`)
	reTryWord      = regexp.MustCompile(`try\s*:`)
	reExceptWord   = regexp.MustCompile(`except\b`)
	reFinallyWord  = regexp.MustCompile(`finally\s*:`)
	reReturnOrOut  = regexp.MustCompile(`\breturn\b|\bprintf?\b|println|console\.log|cout\s*<<`)
)

type runnerResultJSON struct {
	ExitCode            int    `json:"exitCode"`
	Signal              int    `json:"signal"`
	SignalName          string `json:"signalName"`
	CpuTimeMs           int64  `json:"cpuTimeMs"`
	WallTimeMs          int64  `json:"wallTimeMs"`
	MemoryKb            int64  `json:"memoryKb"`
	TimedOut            bool   `json:"timedOut"`
	MemoryLimitExceeded bool   `json:"memoryLimitExceeded"`
	OutputLimitExceeded bool   `json:"outputLimitExceeded"`
}

type limitedBuffer struct {
	buf       bytes.Buffer
	limit     int
	totalSeen int
}

func (lb *limitedBuffer) Write(p []byte) (int, error) {
	lb.totalSeen += len(p)
	remain := lb.limit - lb.buf.Len()
	if remain > 0 {
		if len(p) <= remain {
			lb.buf.Write(p)
		} else {
			lb.buf.Write(p[:remain])
		}
	}
	return len(p), nil
}

func (lb *limitedBuffer) String() string {
	return lb.buf.String()
}

type compiledProgram struct {
	tempDir       string
	runBin        string
	runArgs       []string
	env           []string
	timeLimitMs   int
	memoryLimitMb int
	rlimitAsMb    int
}

type spawnResult struct {
	code                int
	signalName          string
	stdout              string
	stderr              string
	timedOut            bool
	memoryLimitExceeded bool
	outputLimitExceeded bool
	timeMs              int64
	memoryKb            int64
	notFound            bool
}

type Runner struct {
	concurrencyLimit int
	sem              chan struct{}
	activeJobs       int64
	queuedJobs       int64
	runnerBin        string
	startedAt        time.Time

	binMu    sync.RWMutex
	binCache map[string]string

	rtMu           sync.RWMutex
	runtimeCache   map[string]RuntimeInfo
	runtimeExpires time.Time
}

func NewRunner() *Runner {
	limit := 3
	if raw := strings.TrimSpace(os.Getenv("OJ_MAX_CONCURRENCY")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			limit = n
		}
	}
	if limit < 1 {
		limit = 1
	} else if limit > 16 {
		limit = 16
	}

	runnerBin := strings.TrimSpace(os.Getenv("OJ_RUNNER_BIN"))
	if runnerBin == "" {
		if _, err := os.Stat("/oj/ksb-oj-runner"); err == nil {
			runnerBin = "/oj/ksb-oj-runner"
		}
	} else if _, err := os.Stat(runnerBin); err != nil {
		runnerBin = ""
	}

	return &Runner{
		concurrencyLimit: limit,
		sem:              make(chan struct{}, limit),
		runnerBin:        runnerBin,
		startedAt:        time.Now(),
		binCache:         make(map[string]string),
	}
}

func (r *Runner) QueueMetrics() QueueMetrics {
	return QueueMetrics{
		ConcurrencyLimit: r.concurrencyLimit,
		ActiveJobs:       int(atomic.LoadInt64(&r.activeJobs)),
		QueuedJobs:       int(atomic.LoadInt64(&r.queuedJobs)),
	}
}

func (r *Runner) UptimeSec() int64 {
	return int64(time.Since(r.startedAt).Seconds())
}

func (r *Runner) EngineName() string {
	if r.runnerBin != "" {
		return "go+cpp-sandbox"
	}
	return "go-sandbox"
}

func (r *Runner) withSlot(ctx context.Context, fn func() error) error {
	atomic.AddInt64(&r.queuedJobs, 1)
	select {
	case r.sem <- struct{}{}:
		atomic.AddInt64(&r.queuedJobs, -1)
	case <-ctx.Done():
		atomic.AddInt64(&r.queuedJobs, -1)
		return ctx.Err()
	}
	atomic.AddInt64(&r.activeJobs, 1)
	defer func() {
		atomic.AddInt64(&r.activeJobs, -1)
		<-r.sem
	}()
	return fn()
}

func baseEnv(tempDir string) []string {
	pathEnv := os.Getenv("PATH")
	if pathEnv == "" {
		pathEnv = "/usr/local/bin:/usr/bin:/bin"
	}
	return []string{
		"PATH=" + pathEnv,
		"HOME=" + tempDir,
		"PYTHONIOENCODING=utf-8",
		"PYTHONDONTWRITEBYTECODE=1",
	}
}

func spawnDirect(bin string, args []string, cwd string, stdin string, timeoutMs int, env []string, maxOut int) spawnResult {
	start := time.Now()
	if maxOut <= 0 {
		maxOut = MaxOutputBytes
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(timeoutMs)*time.Millisecond)
	defer cancel()

	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Dir = cwd
	cmd.Env = env
	if stdin != "" {
		cmd.Stdin = strings.NewReader(stdin)
	}
	outBuf := &limitedBuffer{limit: maxOut}
	errBuf := &limitedBuffer{limit: maxOut}
	cmd.Stdout = outBuf
	cmd.Stderr = errBuf

	err := cmd.Run()
	elapsed := time.Since(start).Milliseconds()

	res := spawnResult{
		code:     0,
		stdout:   outBuf.String(),
		stderr:   errBuf.String(),
		timeMs:   elapsed,
		memoryKb: 0,
	}
	if outBuf.totalSeen > maxOut {
		res.outputLimitExceeded = true
	}
	if err != nil {
		if errors.Is(err, exec.ErrNotFound) {
			res.notFound = true
			res.code = -1
			res.stderr = err.Error()
			return res
		}
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			res.timedOut = true
			res.code = -1
			return res
		}
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			res.code = exitErr.ExitCode()
			if cmd.ProcessState != nil && cmd.ProcessState.SysUsage() != nil {
				// fallback memory stays 0 on non-runner path
			}
			return res
		}
		res.code = -1
		res.stderr = err.Error()
	}
	return res
}

func (r *Runner) spawnSandboxed(compiled *compiledProgram, stdin string) spawnResult {
	if r.runnerBin == "" {
		return spawnDirect(compiled.runBin, compiled.runArgs, compiled.tempDir, stdin, compiled.timeLimitMs, compiled.env, MaxOutputBytes)
	}

	resFile := filepath.Join(compiled.tempDir, fmt.Sprintf("_res_%d.json", time.Now().UnixNano()))
	defer os.Remove(resFile)

	args := []string{
		"--time-ms", strconv.Itoa(compiled.timeLimitMs),
		"--mem-mb", strconv.Itoa(compiled.memoryLimitMb),
		"--max-out", strconv.Itoa(MaxOutputBytes),
		"--cwd", compiled.tempDir,
		"--result-file", resFile,
	}
	if compiled.rlimitAsMb > 0 {
		args = append(args, "--rlimit-as-mb", strconv.Itoa(compiled.rlimitAsMb))
	}
	args = append(args, "--", compiled.runBin)
	args = append(args, compiled.runArgs...)

	hardTimeout := time.Duration(compiled.timeLimitMs+2000) * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), hardTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, r.runnerBin, args...)
	cmd.Dir = compiled.tempDir
	cmd.Env = compiled.env
	if stdin != "" {
		cmd.Stdin = strings.NewReader(stdin)
	}
	outBuf := &limitedBuffer{limit: MaxOutputBytes}
	errBuf := &limitedBuffer{limit: MaxOutputBytes}
	cmd.Stdout = outBuf
	cmd.Stderr = errBuf

	start := time.Now()
	err := cmd.Run()
	elapsed := time.Since(start).Milliseconds()

	res := spawnResult{
		stdout:   outBuf.String(),
		stderr:   errBuf.String(),
		timeMs:   elapsed,
		memoryKb: 0,
	}

	if data, readErr := os.ReadFile(resFile); readErr == nil {
		var rj runnerResultJSON
		if jErr := json.Unmarshal(data, &rj); jErr == nil {
			res.code = rj.ExitCode
			res.signalName = rj.SignalName
			res.timedOut = rj.TimedOut
			res.memoryLimitExceeded = rj.MemoryLimitExceeded
			res.outputLimitExceeded = rj.OutputLimitExceeded
			res.memoryKb = rj.MemoryKb
			if rj.TimedOut || rj.CpuTimeMs <= 0 {
				if rj.WallTimeMs > 0 {
					res.timeMs = rj.WallTimeMs
				}
			} else {
				res.timeMs = rj.CpuTimeMs
			}
			return res
		}
	}

	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			res.timedOut = true
			res.code = -1
			return res
		}
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			res.code = exitErr.ExitCode()
			return res
		}
		res.code = -1
		if res.stderr == "" {
			res.stderr = err.Error()
		}
	}
	return res
}

func probeBinary(candidates []string) (string, string, bool) {
	tmp := os.TempDir()
	env := []string{"PATH=" + os.Getenv("PATH")}
	for _, cand := range candidates {
		full, err := exec.LookPath(cand)
		if err != nil {
			continue
		}
		for _, flag := range []string{"--version", "-version"} {
			res := spawnDirect(full, []string{flag}, tmp, "", 1500, env, 4096)
			if !res.notFound && res.code == 0 {
				combined := res.stdout + "\n" + res.stderr
				for _, line := range strings.Split(combined, "\n") {
					t := strings.TrimSpace(line)
					if t != "" {
						if len(t) > 80 {
							t = t[:80]
						}
						return cand, t, true
					}
				}
				return cand, cand, true
			}
		}
	}
	return "", "", false
}

func (r *Runner) resolveBinary(candidates []string) string {
	key := strings.Join(candidates, ",")
	r.binMu.RLock()
	if val, ok := r.binCache[key]; ok {
		r.binMu.RUnlock()
		return val
	}
	r.binMu.RUnlock()

	bin, _, ok := probeBinary(candidates)
	if !ok {
		bin = ""
	}
	r.binMu.Lock()
	r.binCache[key] = bin
	r.binMu.Unlock()
	return bin
}

func (r *Runner) DetectRuntimes(forceRefresh bool) map[string]RuntimeInfo {
	r.rtMu.RLock()
	if !forceRefresh && r.runtimeCache != nil && time.Now().Before(r.runtimeExpires) {
		out := r.runtimeCache
		r.rtMu.RUnlock()
		return out
	}
	r.rtMu.RUnlock()

	var wg sync.WaitGroup
	var pyBin, pyVer string
	var pyOk bool
	var gppBin, gppVer string
	var gppOk bool
	var gccBin, gccVer string
	var gccOk bool
	var javacBin, javacVer string
	var javacOk bool
	var javaVer string
	var javaOk bool
	var nodeBin, nodeVer string
	var nodeOk bool

	wg.Add(6)
	go func() { defer wg.Done(); pyBin, pyVer, pyOk = probeBinary([]string{"python3", "python"}) }()
	go func() { defer wg.Done(); gppBin, gppVer, gppOk = probeBinary([]string{"g++", "clang++"}) }()
	go func() { defer wg.Done(); gccBin, gccVer, gccOk = probeBinary([]string{"gcc", "clang"}) }()
	go func() { defer wg.Done(); javacBin, javacVer, javacOk = probeBinary([]string{"javac"}) }()
	go func() { defer wg.Done(); _, javaVer, javaOk = probeBinary([]string{"java"}) }()
	go func() { defer wg.Done(); nodeBin, nodeVer, nodeOk = probeBinary([]string{"node"}) }()
	wg.Wait()

	rt := map[string]RuntimeInfo{
		"python3":    {Available: pyOk, Binary: "python3", Version: ""},
		"cpp":        {Available: gppOk, Binary: "g++", Version: ""},
		"c":          {Available: gccOk, Binary: "gcc", Version: ""},
		"javascript": {Available: nodeOk, Binary: "node", Version: ""},
		"typescript": {Available: nodeOk, Binary: "node", Version: ""},
		"java":       {Available: javacOk && javaOk, Binary: "javac", Version: ""},
	}
	if pyOk {
		rt["python3"] = RuntimeInfo{Available: true, Binary: pyBin, Version: pyVer}
	}
	if gppOk {
		rt["cpp"] = RuntimeInfo{Available: true, Binary: gppBin, Version: gppVer}
	}
	if gccOk {
		rt["c"] = RuntimeInfo{Available: true, Binary: gccBin, Version: gccVer}
	}
	if nodeOk {
		rt["javascript"] = RuntimeInfo{Available: true, Binary: nodeBin, Version: "Node.js " + nodeVer}
		rt["typescript"] = RuntimeInfo{Available: true, Binary: nodeBin, Version: "Node.js " + nodeVer + " (strip-types)"}
	}
	if javacOk && javaOk {
		v := javacVer
		if v == "" {
			v = javaVer
		}
		rt["java"] = RuntimeInfo{Available: true, Binary: javacBin, Version: v}
	}

	r.rtMu.Lock()
	r.runtimeCache = rt
	r.runtimeExpires = time.Now().Add(60 * time.Second)
	r.rtMu.Unlock()
	return rt
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func (r *Runner) prepareProgram(language, sourceCode string, timeLimitMs, memoryLimitMb int) (*compiledProgram, *SandboxRunResult, string) {
	tempDir, err := os.MkdirTemp("", "prismq-hustoj-*")
	if err != nil {
		return nil, &SandboxRunResult{
			Ok: false, Verdict: "RE", ResultCode: ResultRE, Stderr: "创建临时沙箱目录失败: " + err.Error(), RuntimeAvailable: false,
		}, ""
	}
	env := baseEnv(tempDir)

	switch language {
	case "typescript":
		nodeBin := r.resolveBinary([]string{"node"})
		if nodeBin == "" {
			return nil, &SandboxRunResult{
				Ok: false, Verdict: "CE", ResultCode: ResultCE, Stderr: "当前判题沙箱未安装 Node.js", RuntimeAvailable: false,
			}, tempDir
		}
		entry := filepath.Join(tempDir, "main.ts")
		checkFile := filepath.Join(tempDir, "_check.js")
		if err := os.WriteFile(entry, []byte(sourceCode), 0600); err != nil {
			return nil, &SandboxRunResult{Ok: false, Verdict: "RE", ResultCode: ResultRE, Stderr: err.Error(), RuntimeAvailable: true}, tempDir
		}
		stripScript := "const m=require('node:module'),fs=require('node:fs');const s=fs.readFileSync(process.argv[1],'utf8');const out=typeof m.stripTypeScriptTypes==='function'?m.stripTypeScriptTypes(s,{mode:'strip'}):s;fs.writeFileSync(process.argv[2],out,'utf8');"
		stripRes := spawnDirect(nodeBin, []string{"-e", stripScript, entry, checkFile}, tempDir, "", 3000, env, MaxOutputBytes)
		if stripRes.code != 0 {
			msg := stripRes.stderr
			if msg == "" {
				msg = "TypeScript 语法编译失败 (OJ_CE)"
			}
			return nil, &SandboxRunResult{Ok: false, Verdict: "CE", ResultCode: ResultCE, Stderr: msg, TimeMs: stripRes.timeMs, RuntimeAvailable: true}, tempDir
		}
		synRes := spawnDirect(nodeBin, []string{"--no-warnings", "--check", checkFile}, tempDir, "", 3000, env, MaxOutputBytes)
		_ = os.Remove(checkFile)
		if synRes.code != 0 {
			msg := synRes.stderr
			if msg == "" {
				msg = "TypeScript 语法编译失败 (OJ_CE)"
			}
			return nil, &SandboxRunResult{Ok: false, Verdict: "CE", ResultCode: ResultCE, Stderr: msg, TimeMs: synRes.timeMs, RuntimeAvailable: true}, tempDir
		}
		return &compiledProgram{
			tempDir:       tempDir,
			runBin:        nodeBin,
			runArgs:       []string{"--no-warnings", fmt.Sprintf("--max-old-space-size=%d", clampInt(memoryLimitMb, 32, 256)), entry},
			env:           env,
			timeLimitMs:   timeLimitMs,
			memoryLimitMb: memoryLimitMb,
			rlimitAsMb:    0, // Never set tight RLIMIT_AS on V8
		}, nil, tempDir

	case "javascript":
		nodeBin := r.resolveBinary([]string{"node"})
		if nodeBin == "" {
			return nil, &SandboxRunResult{
				Ok: false, Verdict: "CE", ResultCode: ResultCE, Stderr: "当前判题沙箱未安装 Node.js", RuntimeAvailable: false,
			}, tempDir
		}
		entry := filepath.Join(tempDir, "main.js")
		if err := os.WriteFile(entry, []byte(sourceCode), 0600); err != nil {
			return nil, &SandboxRunResult{Ok: false, Verdict: "RE", ResultCode: ResultRE, Stderr: err.Error(), RuntimeAvailable: true}, tempDir
		}
		synRes := spawnDirect(nodeBin, []string{"--check", entry}, tempDir, "", 2500, env, MaxOutputBytes)
		if synRes.code != 0 {
			msg := synRes.stderr
			if msg == "" {
				msg = "JavaScript 语法编译失败 (OJ_CE)"
			}
			return nil, &SandboxRunResult{Ok: false, Verdict: "CE", ResultCode: ResultCE, Stderr: msg, TimeMs: synRes.timeMs, RuntimeAvailable: true}, tempDir
		}
		return &compiledProgram{
			tempDir:       tempDir,
			runBin:        nodeBin,
			runArgs:       []string{fmt.Sprintf("--max-old-space-size=%d", clampInt(memoryLimitMb, 32, 256)), entry},
			env:           env,
			timeLimitMs:   timeLimitMs,
			memoryLimitMb: memoryLimitMb,
			rlimitAsMb:    0,
		}, nil, tempDir

	case "java":
		javacBin := r.resolveBinary([]string{"javac"})
		javaBin := r.resolveBinary([]string{"java"})
		if javacBin == "" || javaBin == "" {
			return nil, &SandboxRunResult{
				Ok: false, Verdict: "CE", ResultCode: ResultCE, Stderr: "当前判题沙箱未安装 OpenJDK 21 (javac/java)", RuntimeAvailable: false,
			}, tempDir
		}
		mainClass := "Main"
		if m := javaPubClassRe.FindStringSubmatch(sourceCode); len(m) == 2 {
			mainClass = m[1]
		} else if m := javaMainClassRe.FindStringSubmatch(sourceCode); len(m) == 2 {
			mainClass = m[1]
		}
		srcFile := filepath.Join(tempDir, mainClass+".java")
		if err := os.WriteFile(srcFile, []byte(sourceCode), 0600); err != nil {
			return nil, &SandboxRunResult{Ok: false, Verdict: "RE", ResultCode: ResultRE, Stderr: err.Error(), RuntimeAvailable: true}, tempDir
		}
		compRes := spawnDirect(javacBin, []string{"-encoding", "UTF-8", "-J-XX:-UsePerfData", "-J-Xms16m", "-J-Xmx192m", srcFile}, tempDir, "", 10000, env, MaxOutputBytes)
		if compRes.code != 0 {
			msg := compRes.stderr
			if msg == "" {
				msg = "Java 编译错误 (OJ_CE)"
			}
			return nil, &SandboxRunResult{Ok: false, Verdict: "CE", ResultCode: ResultCE, Stderr: msg, TimeMs: compRes.timeMs, RuntimeAvailable: true}, tempDir
		}
		tl := timeLimitMs
		if tl < 1500 {
			tl = 1500
		}
		return &compiledProgram{
			tempDir: tempDir,
			runBin:  javaBin,
			runArgs: []string{
				"-Dfile.encoding=UTF-8",
				"-XX:-UsePerfData",
				"-XX:+UseSerialGC",
				"-XX:TieredStopAtLevel=1",
				"-Xms16m",
				fmt.Sprintf("-Xmx%dm", clampInt(memoryLimitMb, 64, 256)),
				"-cp", tempDir,
				mainClass,
			},
			env:           env,
			timeLimitMs:   tl,
			memoryLimitMb: memoryLimitMb,
			rlimitAsMb:    0, // Never set tight RLIMIT_AS on JVM
		}, nil, tempDir

	case "c", "cpp":
		isCpp := language == "cpp"
		cands := []string{"gcc", "clang"}
		srcName := "Main.c"
		if isCpp {
			cands = []string{"g++", "clang++"}
			srcName = "Main.cc"
		}
		compiler := r.resolveBinary(cands)
		if compiler == "" {
			label := "gcc"
			if isCpp {
				label = "g++"
			}
			return nil, &SandboxRunResult{
				Ok: false, Verdict: "CE", ResultCode: ResultCE,
				Stderr:           fmt.Sprintf("当前服务器容器未安装 %s 编译器，请选择 Python 3 或 JavaScript 运行", label),
				RuntimeAvailable: false,
			}, tempDir
		}
		srcFile := filepath.Join(tempDir, srcName)
		exeFile := filepath.Join(tempDir, "Main")
		if err := os.WriteFile(srcFile, []byte(sourceCode), 0600); err != nil {
			return nil, &SandboxRunResult{Ok: false, Verdict: "RE", ResultCode: ResultRE, Stderr: err.Error(), RuntimeAvailable: true}, tempDir
		}
		var compArgs []string
		if isCpp {
			compArgs = []string{"-fno-asm", "-O2", "-Wall", "-lm", "--static", "-std=c++17", srcFile, "-o", exeFile}
		} else {
			compArgs = []string{"-fno-asm", "-O2", "-Wall", "-lm", srcFile, "-o", exeFile}
		}
		compRes := spawnDirect(compiler, compArgs, tempDir, "", 6000, env, MaxOutputBytes)
		if compRes.code != 0 {
			msg := compRes.stderr
			if msg == "" {
				msg = "C/C++ 编译错误 (OJ_CE)"
			}
			return nil, &SandboxRunResult{Ok: false, Verdict: "CE", ResultCode: ResultCE, Stderr: msg, TimeMs: compRes.timeMs, RuntimeAvailable: true}, tempDir
		}
		return &compiledProgram{
			tempDir:       tempDir,
			runBin:        exeFile,
			runArgs:       nil,
			env:           env,
			timeLimitMs:   timeLimitMs,
			memoryLimitMb: memoryLimitMb,
			rlimitAsMb:    memoryLimitMb + 64,
		}, nil, tempDir

	default: // python3
		pyBin := r.resolveBinary([]string{"python3", "python"})
		if pyBin == "" {
			return nil, &SandboxRunResult{
				Ok: false, Verdict: "RE", ResultCode: ResultRE, Stderr: "当前运行容器未安装 python3 解释器", RuntimeAvailable: false,
			}, tempDir
		}
		entry := filepath.Join(tempDir, "Main.py")
		if err := os.WriteFile(entry, []byte(sourceCode), 0600); err != nil {
			return nil, &SandboxRunResult{Ok: false, Verdict: "RE", ResultCode: ResultRE, Stderr: err.Error(), RuntimeAvailable: true}, tempDir
		}
		compRes := spawnDirect(pyBin, []string{"-I", "-B", "-m", "py_compile", entry}, tempDir, "", 2500, env, MaxOutputBytes)
		if compRes.code != 0 {
			msg := compRes.stderr
			if msg == "" {
				msg = "Python 语法编译错误 (OJ_CE)"
			}
			return nil, &SandboxRunResult{Ok: false, Verdict: "CE", ResultCode: ResultCE, Stderr: msg, TimeMs: compRes.timeMs, RuntimeAvailable: true}, tempDir
		}
		return &compiledProgram{
			tempDir:       tempDir,
			runBin:        pyBin,
			runArgs:       []string{"-I", "-B", entry},
			env:           env,
			timeLimitMs:   timeLimitMs,
			memoryLimitMb: memoryLimitMb,
			rlimitAsMb:    0,
		}, nil, tempDir
	}
}

func (r *Runner) executeOnce(compiled *compiledProgram, stdin string) SandboxRunResult {
	res := r.spawnSandboxed(compiled, stdin)

	if res.outputLimitExceeded {
		return SandboxRunResult{
			Ok: false, Verdict: "OLE", ResultCode: ResultOL,
			Stdout: res.stdout, Stderr: fmt.Sprintf("输出超过 %dKB 上限 (OJ_OLE)", MaxOutputBytes/1024),
			TimeMs: res.timeMs, MemoryKb: res.memoryKb, RuntimeAvailable: true, JudgedBy: "kaoshibao-oj",
		}
	}
	if res.timedOut || res.signalName == "SIGXCPU" {
		return SandboxRunResult{
			Ok: false, Verdict: "TLE", ResultCode: ResultTL,
			Stdout: res.stdout, Stderr: fmt.Sprintf("程序运行超过 %dms 时间限制 (OJ_TLE)", compiled.timeLimitMs),
			TimeMs: res.timeMs, MemoryKb: res.memoryKb, RuntimeAvailable: true, JudgedBy: "kaoshibao-oj",
		}
	}
	if res.memoryLimitExceeded || mleStderrRe.MatchString(res.stderr) {
		msg := fmt.Sprintf("程序内存超出 %dMB 限制 (OJ_MLE)", compiled.memoryLimitMb)
		if res.stderr != "" {
			msg += "\n" + res.stderr
		}
		return SandboxRunResult{
			Ok: false, Verdict: "MLE", ResultCode: ResultML,
			Stdout: res.stdout, Stderr: msg,
			TimeMs: res.timeMs, MemoryKb: res.memoryKb, RuntimeAvailable: true, JudgedBy: "kaoshibao-oj",
		}
	}
	if res.code != 0 {
		msg := res.stderr
		if msg == "" {
			if res.signalName == "SIGSEGV" {
				msg = "段错误 SIGSEGV (OJ_RE)"
			} else if res.signalName != "" {
				msg = fmt.Sprintf("程序异常终止 (%s)", res.signalName)
			} else {
				msg = fmt.Sprintf("程序异常退出 (%d)", res.code)
			}
		}
		return SandboxRunResult{
			Ok: false, Verdict: "RE", ResultCode: ResultRE,
			Stdout: res.stdout, Stderr: msg,
			TimeMs: res.timeMs, MemoryKb: res.memoryKb, RuntimeAvailable: true, JudgedBy: "kaoshibao-oj",
		}
	}

	return SandboxRunResult{
		Ok: true, Verdict: "AC", ResultCode: ResultAC,
		Stdout: res.stdout, Stderr: res.stderr,
		TimeMs: res.timeMs, MemoryKb: res.memoryKb, RuntimeAvailable: true, JudgedBy: "kaoshibao-oj",
	}
}

func (r *Runner) RunCode(ctx context.Context, req RunRequest) SandboxRunResult {
	var result SandboxRunResult
	err := r.withSlot(ctx, func() error {
		lang := NormalizeLanguage(req.Language)
		userCode := strings.ReplaceAll(req.Code, "\r\n", "\n")
		if strings.TrimSpace(userCode) == "" {
			result = SandboxRunResult{
				Ok: false, Verdict: "CE", ResultCode: ResultCE, Stderr: "代码内容为空，请先编写代码", RuntimeAvailable: true, JudgedBy: "kaoshibao-oj",
			}
			return nil
		}
		assembled := AssembleSource(userCode, lang, req.Config)
		if safetyErr := CheckCodeSafety(assembled); safetyErr != "" {
			result = SandboxRunResult{
				Ok: false, Verdict: "RE", ResultCode: ResultRE, Stderr: safetyErr, RuntimeAvailable: true, JudgedBy: "kaoshibao-oj",
			}
			return nil
		}

		timeoutMs := 2000
		if req.TimeoutMs != nil {
			timeoutMs = *req.TimeoutMs
		} else if req.Config != nil && req.Config.TimeLimitMs > 0 {
			timeoutMs = req.Config.TimeLimitMs
		}
		timeoutMs = clampInt(timeoutMs, 500, 5000)

		memMb := 128
		if req.MemoryLimitMb != nil {
			memMb = *req.MemoryLimitMb
		} else if req.Config != nil && req.Config.MemoryLimitMb > 0 {
			memMb = req.Config.MemoryLimitMb
		}
		memMb = clampInt(memMb, 32, 512)

		compiled, failRes, tempDir := r.prepareProgram(lang, assembled, timeoutMs, memMb)
		if tempDir != "" {
			defer os.RemoveAll(tempDir)
		}
		if failRes != nil {
			failRes.JudgedBy = "kaoshibao-oj"
			result = *failRes
			return nil
		}
		result = r.executeOnce(compiled, req.Stdin)
		return nil
	})
	if err != nil {
		return SandboxRunResult{
			Ok: false, Verdict: "TLE", ResultCode: ResultTL, Stderr: "判题队列等待取消或超时", RuntimeAvailable: true, JudgedBy: "kaoshibao-oj",
		}
	}
	return result
}

type checklistRule struct {
	name  string
	check func(code string) (bool, string)
}

func buildChecklist(stem, refCode string) []checklistRule {
	combined := stem + "\n" + refCode
	var rules []checklistRule

	matches := pyDefNameRe.FindAllStringSubmatch(refCode, -1)
	if len(matches) > 0 {
		names := make([]string, 0, len(matches))
		for _, m := range matches {
			names = append(names, m[1])
		}
		joined := strings.Join(names, ", ")
		rules = append(rules, checklistRule{
			name: fmt.Sprintf("函数接口校验 (%s)", joined),
			check: func(code string) (bool, string) {
				var missing []string
				for _, fn := range names {
					re := regexp.MustCompile(`def\s+` + regexp.QuoteMeta(fn) + `\s*\(`)
					if !re.MatchString(code) {
						missing = append(missing, fn)
					}
				}
				if len(missing) == 0 {
					return true, fmt.Sprintf("已正确定义函数 %s", joined)
				}
				return false, fmt.Sprintf("缺少要求的函数定义：%s", strings.Join(missing, ", "))
			},
		})
	}

	if reSession.MatchString(combined) {
		rules = append(rules, checklistRule{
			name: "会话复用与连接配置 (requests.Session)",
			check: func(code string) (bool, string) {
				if reSessionCall.MatchString(code) {
					return true, "已使用 requests.Session() 维护会话与连接复用"
				}
				return false, "未检测到 requests.Session() 会话对象"
			},
		})
	}
	if reTimeout.MatchString(combined) {
		rules = append(rules, checklistRule{
			name: "网络请求超时控制 (timeout)",
			check: func(code string) (bool, string) {
				if reTimeoutCall.MatchString(code) {
					return true, "已显式配置 timeout 超时参数"
				}
				return false, "建议显式设置 timeout 参数防止请求无限阻塞"
			},
		})
	}
	if reSqlite.MatchString(combined) {
		rules = append(rules, checklistRule{
			name: "参数化 SQL 与事务持久化 (sqlite3)",
			check: func(code string) (bool, string) {
				if reSqliteParam.MatchString(code) && reCommitCall.MatchString(code) {
					return true, "已使用参数化 ? 占位符与 conn.commit() 提交事务"
				}
				return false, "需使用参数化占位符 (?) 并调用 conn.commit() 持久化"
			},
		})
	}
	if reMongo.MatchString(combined) {
		rules = append(rules, checklistRule{
			name: "MongoDB 幂等写入与异常处理 (upsert)",
			check: func(code string) (bool, string) {
				if reMongoUpsert.MatchString(code) {
					return true, "已配置 update_one(..., upsert=True) 实现去重写入"
				}
				return false, "未检测到 update_one(..., upsert=True) 幂等写入写法"
			},
		})
	}
	if reSelenium.MatchString(combined) {
		rules = append(rules, checklistRule{
			name: "Selenium 显式等待与无头配置",
			check: func(code string) (bool, string) {
				if reWaitCall.MatchString(code) && reQuitCall.MatchString(code) {
					return true, "已使用 WebDriverWait 显式等待并在结束时调用 quit()"
				}
				return false, "需结合 WebDriverWait 显式等待及 driver.quit() 释放进程"
			},
		})
	}
	if reCookie.MatchString(combined) {
		rules = append(rules, checklistRule{
			name: "Cookie 安全拆分 split(\"=\", 1)",
			check: func(code string) (bool, string) {
				if reCookieCall.MatchString(code) {
					return true, "已使用 split(\"=\", 1) 避免值内等号误拆"
				}
				return false, "请使用 split(\"=\", 1) 解析 Cookie 键值对"
			},
		})
	}
	if reSha.MatchString(combined) {
		rules = append(rules, checklistRule{
			name: "SHA-256 内容指纹生成与集合去重",
			check: func(code string) (bool, string) {
				if reShaCall.MatchString(code) {
					return true, "已计算 SHA-256 hex 摘要指纹"
				}
				return false, "需使用 hashlib.sha256(...).hexdigest() 生成内容指纹"
			},
		})
	}
	if reLxml.MatchString(combined) {
		rules = append(rules, checklistRule{
			name: "XPath / 正则结构抽取与清洗",
			check: func(code string) (bool, string) {
				if reLxmlParse.MatchString(code) && reLxmlSub.MatchString(code) {
					return true, "已结合结构解析与正则清洗提取字段"
				}
				return false, "需使用解析器定位并结合正则清洗字段"
			},
		})
	}
	if reTryRef.MatchString(refCode) {
		rules = append(rules, checklistRule{
			name: "异常捕获与资源释放保障 (try / finally)",
			check: func(code string) (bool, string) {
				if reTryWord.MatchString(code) && (reExceptWord.MatchString(code) || reFinallyWord.MatchString(code)) {
					return true, "具备异常捕获与连接资源回收逻辑"
				}
				return false, "建议补充 try...except / finally 保证连接关闭与容错"
			},
		})
	}
	if len(rules) < 3 {
		rules = append(rules, checklistRule{
			name: "有效逻辑与返回值完整性",
			check: func(code string) (bool, string) {
				nonComment := 0
				for _, ln := range strings.Split(code, "\n") {
					t := strings.TrimSpace(ln)
					if t != "" && !strings.HasPrefix(t, "#") && !strings.HasPrefix(t, "//") && t != "pass" {
						nonComment++
					}
				}
				if nonComment >= 3 && reReturnOrOut.MatchString(code) {
					return true, "函数主体包含有效控制流与返回/输出语句"
				}
				return false, "代码主体尚未完整实现（缺少 return / 输出或逻辑过短）"
			},
		})
	}
	return rules
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

func round1(v float64) float64 {
	return math.Round(v*10) / 10
}

func round4(v float64) float64 {
	return math.Round(v*10000) / 10000
}

func (r *Runner) JudgeSubmission(ctx context.Context, req JudgeRequest) JudgeResultPayload {
	var result JudgeResultPayload
	err := r.withSlot(ctx, func() error {
		result = r.judgeInner(req)
		result.JudgedBy = "kaoshibao-oj"
		return nil
	})
	if err != nil {
		maxScore := 10.0
		if req.MaxScore != nil && *req.MaxScore >= 1 {
			maxScore = *req.MaxScore
		}
		return JudgeResultPayload{
			Verdict: "TLE", ResultCode: ResultTL, MaxScore: maxScore, TotalCount: 1,
			Feedback: "判题队列等待取消或超时", JudgedBy: "kaoshibao-oj",
		}
	}
	return result
}

func (r *Runner) judgeInner(req JudgeRequest) JudgeResultPayload {
	maxScore := 10.0
	if req.MaxScore != nil && *req.MaxScore >= 1 {
		maxScore = *req.MaxScore
	}
	lang := NormalizeLanguage(req.Language)
	rawUserCode := strings.ReplaceAll(req.UserCode, "\r\n", "\n")

	if strings.TrimSpace(rawUserCode) == "" {
		return JudgeResultPayload{
			Verdict: "CE", ResultCode: ResultCE, MaxScore: maxScore, TotalCount: 1,
			TestResults: []TestCaseResult{{
				Index: 1, Name: "代码完整性检查", Status: "CE", ResultCode: ResultCE,
				Passed: false, Score: 0, MaxScore: maxScore, Message: "提交代码为空",
			}},
			Feedback: "请先输入实现代码后再提交评测",
		}
	}

	assembled := AssembleSource(rawUserCode, lang, req.Config)
	if safetyErr := CheckCodeSafety(assembled); safetyErr != "" {
		return JudgeResultPayload{
			Verdict: "RE", ResultCode: ResultRE, MaxScore: maxScore, TotalCount: 1,
			TestResults: []TestCaseResult{{
				Index: 1, Name: "沙箱安全检查", Status: "RE", ResultCode: ResultRE,
				Passed: false, Score: 0, MaxScore: maxScore, Message: safetyErr,
			}},
			Feedback: safetyErr,
		}
	}

	var testCases []TestPair
	if req.Config != nil {
		for _, tc := range req.Config.TestCases {
			testCases = append(testCases, tc)
		}
	}
	judgeMode := "oi"
	if req.Config != nil && req.Config.JudgeMode == "acm" {
		judgeMode = "acm"
	}
	timeLimitMs := 2000
	if req.Config != nil && req.Config.TimeLimitMs > 0 {
		timeLimitMs = req.Config.TimeLimitMs
	}
	timeLimitMs = clampInt(timeLimitMs, 500, 5000)
	memLimitMb := 128
	if req.Config != nil && req.Config.MemoryLimitMb > 0 {
		memLimitMb = req.Config.MemoryLimitMb
	}
	memLimitMb = clampInt(memLimitMb, 32, 512)

	// Mode 1: HUSTOJ .in/.out + compare_zoj
	if len(testCases) > 0 {
		compiled, failRes, tempDir := r.prepareProgram(lang, assembled, timeLimitMs, memLimitMb)
		if tempDir != "" {
			defer os.RemoveAll(tempDir)
		}
		if failRes != nil {
			firstLine := strings.SplitN(failRes.Stderr, "\n", 2)[0]
			return JudgeResultPayload{
				Verdict: failRes.Verdict, ResultCode: failRes.ResultCode,
				MaxScore: maxScore, TotalCount: len(testCases), TimeMs: failRes.TimeMs,
				TestResults: []TestCaseResult{{
					Index: 1, Name: "编译检查 (compile)", Status: failRes.Verdict, ResultCode: failRes.ResultCode,
					Passed: false, Score: 0, MaxScore: maxScore, TimeMs: failRes.TimeMs, Message: failRes.Stderr,
				}},
				Feedback: fmt.Sprintf("编译错误 (%s)：%s", failRes.Verdict, firstLine),
			}
		}

		testResults := make([]TestCaseResult, 0, len(testCases))
		passCount := 0
		var totalTimeMs int64
		var peakMemKb int64
		firstFatal := ""
		perCase := round2(maxScore / float64(len(testCases)))

		for i, tc := range testCases {
			execRes := r.executeOnce(compiled, tc.Input)
			totalTimeMs += execRes.TimeMs
			if execRes.MemoryKb > peakMemKb {
				peakMemKb = execRes.MemoryKb
			}
			ptMax := perCase
			if tc.Score != nil {
				ptMax = *tc.Score
			} else if i == len(testCases)-1 {
				ptMax = round2(maxScore - perCase*float64(len(testCases)-1))
			}
			name := tc.Name
			if name == "" {
				name = fmt.Sprintf("%d.in", i+1)
			}

			if !execRes.Ok {
				if firstFatal == "" {
					firstFatal = execRes.Verdict
				}
				testResults = append(testResults, TestCaseResult{
					Index: i + 1, Name: name, Status: execRes.Verdict, ResultCode: execRes.ResultCode,
					Passed: false, Score: 0, MaxScore: ptMax, TimeMs: execRes.TimeMs, MemoryKb: execRes.MemoryKb, Message: execRes.Stderr,
				})
				if judgeMode == "acm" {
					break
				}
				continue
			}

			cmp := CompareZoj(tc.Output, execRes.Stdout)
			passed := cmp.Status == "AC"
			if passed {
				passCount++
			} else if firstFatal == "" {
				firstFatal = cmp.Status
			}
			sc := 0.0
			if passed {
				sc = ptMax
			}
			testResults = append(testResults, TestCaseResult{
				Index: i + 1, Name: name, Status: cmp.Status, ResultCode: cmp.ResultCode,
				Passed: passed, Score: sc, MaxScore: ptMax, TimeMs: execRes.TimeMs, MemoryKb: execRes.MemoryKb, Message: cmp.Detail,
			})
			if !passed && judgeMode == "acm" {
				break
			}
		}

		passRate := round4(float64(passCount) / float64(len(testCases)))
		finalVerdict := "WA"
		if passCount == len(testCases) {
			finalVerdict = "AC"
		} else if passCount > 0 && judgeMode == "oi" {
			finalVerdict = "PC"
		} else if firstFatal != "" {
			finalVerdict = firstFatal
		}
		earned := 0.0
		if passCount == len(testCases) {
			earned = maxScore
		} else if judgeMode != "acm" {
			sum := 0.0
			for _, tr := range testResults {
				sum += tr.Score
			}
			earned = round1(sum)
		}
		var feedback string
		switch finalVerdict {
		case "AC":
			feedback = fmt.Sprintf("答案正确 (OJ_AC)：全部 %d 组 .in/.out 测试数据通过", len(testCases))
		case "PC":
			feedback = fmt.Sprintf("部分正确 (OJ_PC)：通过 %d / %d 个测试点 (pass_rate=%d%%)", passCount, len(testCases), int(math.Round(passRate*100)))
		default:
			feedback = fmt.Sprintf("%s (%s)：通过 %d / %d 个测试点", VerdictLabels[finalVerdict], finalVerdict, passCount, len(testCases))
		}

		return JudgeResultPayload{
			Verdict: finalVerdict, ResultCode: VerdictToCode[finalVerdict],
			PassRate: passRate, Score: earned, MaxScore: maxScore,
			PassCount: passCount, TotalCount: len(testCases),
			TimeMs: totalTimeMs, MemoryKb: peakMemKb,
			TestResults: testResults, Feedback: feedback,
		}
	}

	// Mode 2: AST + Mock/Functional Sandbox Harness
	refCode := StripMarkdownCodeFence(req.ReferenceAnswer)
	started := time.Now()
	checklist := buildChecklist(req.Stem, refCode)
	timedOut := false
	compileErr := ""
	runtimeErr := ""
	var harnessPeakMem int64
	type dynCase struct {
		Name    string `json:"name"`
		Passed  bool   `json:"passed"`
		Message string `json:"message"`
	}
	var dynCases []dynCase

	if lang == "python3" {
		if pyBin := r.resolveBinary([]string{"python3", "python"}); pyBin != "" {
			if tempDir, err := os.MkdirTemp("", "prismq-judge-*"); err == nil {
				defer os.RemoveAll(tempDir)
				userFile := filepath.Join(tempDir, "user_code.py")
				harnessFile := filepath.Join(tempDir, "harness.py")
				_ = os.WriteFile(userFile, []byte(assembled), 0600)
				_ = os.WriteFile(harnessFile, []byte(pythonFallbackHarness), 0600)
				compiled := &compiledProgram{
					tempDir: tempDir, runBin: pyBin,
					runArgs: []string{"-I", "-B", harnessFile, userFile},
					env: baseEnv(tempDir), timeLimitMs: 3500, memoryLimitMb: memLimitMb,
				}
				res := r.spawnSandboxed(compiled, "")
				harnessPeakMem = res.memoryKb
				if res.timedOut {
					timedOut = true
				} else if trimmed := strings.TrimSpace(res.stdout); trimmed != "" {
					lines := strings.Split(trimmed, "\n")
					lastLine := lines[len(lines)-1]
					var parsed struct {
						CompileError string    `json:"compileError"`
						RuntimeError string    `json:"runtimeError"`
						Results      []dynCase `json:"results"`
					}
					if jErr := json.Unmarshal([]byte(lastLine), &parsed); jErr == nil {
						compileErr = parsed.CompileError
						runtimeErr = parsed.RuntimeError
						dynCases = parsed.Results
					}
				}
			}
		}
	} else {
		_, failRes, tempDir := r.prepareProgram(lang, assembled, timeLimitMs, memLimitMb)
		if tempDir != "" {
			defer os.RemoveAll(tempDir)
		}
		if failRes != nil {
			compileErr = failRes.Stderr
		}
	}

	totalTimeMs := time.Since(started).Milliseconds()
	if totalTimeMs < 1 {
		totalTimeMs = 1
	}

	if timedOut {
		return JudgeResultPayload{
			Verdict: "TLE", ResultCode: ResultTL, MaxScore: maxScore, TotalCount: len(checklist),
			TimeMs: totalTimeMs, MemoryKb: harnessPeakMem,
			TestResults: []TestCaseResult{{
				Index: 1, Name: "沙箱超时检测", Status: "TLE", ResultCode: ResultTL,
				Passed: false, Score: 0, MaxScore: maxScore, TimeMs: totalTimeMs, MemoryKb: harnessPeakMem, Message: "程序执行超时 (OJ_TLE)",
			}},
			Feedback: "运行超时 (OJ_TLE)：请检查循环终止条件与超时配置",
		}
	}
	if compileErr != "" {
		tc := len(checklist)
		if tc < 1 {
			tc = 1
		}
		return JudgeResultPayload{
			Verdict: "CE", ResultCode: ResultCE, MaxScore: maxScore, TotalCount: tc,
			TimeMs: totalTimeMs, MemoryKb: harnessPeakMem,
			TestResults: []TestCaseResult{{
				Index: 1, Name: "语法与编译校验", Status: "CE", ResultCode: ResultCE,
				Passed: false, Score: 0, MaxScore: maxScore, TimeMs: totalTimeMs, Message: compileErr,
			}},
			Feedback: "编译/语法错误 (OJ_CE)：" + compileErr,
		}
	}
	if runtimeErr != "" {
		tc := len(checklist)
		if tc < 1 {
			tc = 1
		}
		return JudgeResultPayload{
			Verdict: "RE", ResultCode: ResultRE, MaxScore: maxScore, TotalCount: tc,
			TimeMs: totalTimeMs, MemoryKb: harnessPeakMem,
			TestResults: []TestCaseResult{{
				Index: 1, Name: "模块加载与运行时检查", Status: "RE", ResultCode: ResultRE,
				Passed: false, Score: 0, MaxScore: maxScore, TimeMs: totalTimeMs, Message: runtimeErr,
			}},
			Feedback: "运行时异常 (OJ_RE)：" + runtimeErr,
		}
	}

	combined := make([]dynCase, 0, len(dynCases)+len(checklist))
	combined = append(combined, dynCases...)
	for _, rule := range checklist {
		ok, msg := rule.check(assembled)
		combined = append(combined, dynCase{Name: rule.name, Passed: ok, Message: msg})
	}
	totalCount := len(combined)
	if totalCount == 0 {
		totalCount = 1
	}
	perPt := round2(maxScore / float64(totalCount))
	passCount := 0
	testResults := make([]TestCaseResult, 0, len(combined))
	for i, c := range combined {
		if c.Passed {
			passCount++
		}
		ptMax := perPt
		if i == len(combined)-1 {
			ptMax = round2(maxScore - perPt*float64(totalCount-1))
		}
		st := "WA"
		rc := ResultWA
		sc := 0.0
		if c.Passed {
			st = "AC"
			rc = ResultAC
			sc = ptMax
		}
		tMs := totalTimeMs / int64(totalCount)
		if tMs < 1 {
			tMs = 1
		}
		testResults = append(testResults, TestCaseResult{
			Index: i + 1, Name: c.Name, Status: st, ResultCode: rc,
			Passed: c.Passed, Score: sc, MaxScore: ptMax, TimeMs: tMs, MemoryKb: harnessPeakMem, Message: c.Message,
		})
	}
	passRate := round4(float64(passCount) / float64(totalCount))
	earned := 0.0
	if passCount == totalCount {
		earned = maxScore
	} else {
		sum := 0.0
		for _, tr := range testResults {
			sum += tr.Score
		}
		earned = round1(sum)
	}
	verdict := "WA"
	if passCount == totalCount {
		verdict = "AC"
	} else if passCount > 0 {
		verdict = "PC"
	}
	var feedback string
	switch verdict {
	case "AC":
		feedback = fmt.Sprintf("答案正确 (OJ_AC)：通过全部 %d 个测试点", totalCount)
	case "PC":
		feedback = fmt.Sprintf("部分正确 (OJ_PC)：通过 %d / %d 个测试点", passCount, totalCount)
	default:
		feedback = fmt.Sprintf("答案错误 (OJ_WA)：通过 0 / %d 个测试点", totalCount)
	}

	return JudgeResultPayload{
		Verdict: verdict, ResultCode: VerdictToCode[verdict],
		PassRate: passRate, Score: earned, MaxScore: maxScore,
		PassCount: passCount, TotalCount: totalCount,
		TimeMs: totalTimeMs, MemoryKb: harnessPeakMem,
		TestResults: testResults, Feedback: feedback,
	}
}
