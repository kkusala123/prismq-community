package oj

import (
	"fmt"
	"regexp"
	"strings"
	"unicode"
)

type safetyRule struct {
	re     *regexp.Regexp
	reason string
}

var dangerousPatterns = []safetyRule{
	{
		re:     regexp.MustCompile(`\b(?:os\.system|os\.popen|os\.spawn|os\.exec|os\.fork|os\.kill|os\.chmod|os\.chown)\b`),
		reason: "安全拦截 (OJ_RE)：沙箱禁止调用系统进程或权限变更接口",
	},
	{
		re:     regexp.MustCompile(`\b(?:subprocess|pty|ctypes|multiprocessing|fcntl|signal)\b`),
		reason: "安全拦截 (OJ_RE)：沙箱禁止加载底层进程控制模块",
	},
	{
		re:     regexp.MustCompile(`\b(?:__import__\s*\(\s*['"](?:os|subprocess|ctypes)['"]|eval\s*\(|exec\s*\()`),
		reason: "安全拦截 (OJ_RE)：禁止动态导入受限模块或执行 eval/exec",
	},
	{
		re:     regexp.MustCompile(`\b(?:child_process|cluster|worker_threads)\b`),
		reason: "安全拦截 (OJ_RE)：Node 沙箱禁止创建子进程",
	},
	{
		re:     regexp.MustCompile(`\b(?:system|popen|fork|execl|execv|execve)\s*\(`),
		reason: "安全拦截 (OJ_RE)：C/C++ 沙箱禁止创建子进程或执行系统命令",
	},
	{
		re:     regexp.MustCompile(`shutil\.rmtree\s*\(\s*['"]\/['"]|rmSync\s*\(\s*['"]\/['"]`),
		reason: "安全拦截 (OJ_RE)：禁止越权删除根目录文件",
	},
	{
		re:     regexp.MustCompile(`\b(?:ProcessBuilder|Runtime\s*\.\s*getRuntime\s*\(\s*\)\s*\.\s*exec)\b`),
		reason: "安全拦截 (OJ_RE)：Java 沙箱禁止创建外部系统进程",
	},
}

var (
	fullFenceRe = regexp.MustCompile("(?s)^```[a-zA-Z0-9_+#-]*\\s*\\n(.*?)```$")
	anyFenceRe  = regexp.MustCompile("(?s)```[a-zA-Z0-9_+#-]*\\s*\\n(.*?)```")
)

func StripMarkdownCodeFence(raw string) string {
	s := strings.TrimSpace(strings.ReplaceAll(raw, "\r\n", "\n"))
	if m := fullFenceRe.FindStringSubmatch(s); len(m) == 2 {
		return strings.TrimSpace(m[1])
	}
	if m := anyFenceRe.FindStringSubmatch(s); len(m) == 2 {
		return strings.TrimSpace(m[1])
	}
	return s
}

func CheckCodeSafety(code string) string {
	for _, rule := range dangerousPatterns {
		if rule.re.MatchString(code) {
			return rule.reason
		}
	}
	return ""
}

func AssembleSource(userCode string, language string, cfg *ProblemConfig) string {
	if cfg == nil {
		return userCode
	}
	prepend := strings.TrimSpace(cfg.PrependCode[language])
	appendCode := strings.TrimSpace(cfg.AppendCode[language])
	if prepend == "" && appendCode == "" {
		return userCode
	}
	parts := make([]string, 0, 3)
	if prepend != "" {
		parts = append(parts, prepend)
	}
	if userCode != "" {
		parts = append(parts, userCode)
	}
	if appendCode != "" {
		parts = append(parts, appendCode)
	}
	return strings.Join(parts, "\n\n")
}

func normalizeLineEndsAndRtrim(raw string) ([]string, string) {
	s := strings.ReplaceAll(raw, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	lines := strings.Split(s, "\n")
	for i := range lines {
		lines[i] = strings.TrimRight(lines[i], " \t")
	}
	for len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	return lines, strings.Join(lines, "\n")
}

func stripAllWhitespace(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if unicode.IsSpace(r) {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func sliceUTF16Units(s string, maxUnits int) string {
	units := 0
	var b strings.Builder
	for _, r := range s {
		w := 1
		if r >= 0x10000 {
			w = 2
		}
		if units+w > maxUnits {
			break
		}
		b.WriteRune(r)
		units += w
	}
	return b.String()
}

func CompareZoj(stdOutRaw, userOutRaw string) CompareResult {
	stdLines, stdNorm := normalizeLineEndsAndRtrim(stdOutRaw)
	usrLines, usrNorm := normalizeLineEndsAndRtrim(userOutRaw)

	if stdNorm == usrNorm {
		return CompareResult{
			Status:     "AC",
			ResultCode: ResultAC,
			Detail:     "输出与标准答案完全一致 (OJ_AC)",
		}
	}

	stdCompact := stripAllWhitespace(stdNorm)
	usrCompact := stripAllWhitespace(usrNorm)
	if stdCompact == usrCompact && len(stdCompact) > 0 {
		return CompareResult{
			Status:     "PE",
			ResultCode: ResultPE,
			Detail:     "格式错误 (OJ_PE)：非空白输出正确，但空格或换行符格式与标准输出不一致",
		}
	}

	maxLen := len(stdLines)
	if len(usrLines) > maxLen {
		maxLen = len(usrLines)
	}
	diffLine := 1
	expectedPreview := ""
	actualPreview := ""
	for i := 0; i < maxLen; i++ {
		sl := ""
		ul := ""
		hasStd := i < len(stdLines)
		hasUsr := i < len(usrLines)
		if hasStd {
			sl = stdLines[i]
		}
		if hasUsr {
			ul = usrLines[i]
		}
		if sl != ul {
			diffLine = i + 1
			if hasStd {
				expectedPreview = sliceUTF16Units(sl, 60)
			} else {
				expectedPreview = "<EOF>"
			}
			if hasUsr {
				actualPreview = sliceUTF16Units(ul, 60)
			} else {
				actualPreview = "<EOF>"
			}
			break
		}
	}

	return CompareResult{
		Status:     "WA",
		ResultCode: ResultWA,
		Detail:     fmt.Sprintf("第 %d 行输出不符 (OJ_WA)：期望 \"%s\"，实际 \"%s\"", diffLine, expectedPreview, actualPreview),
	}
}
