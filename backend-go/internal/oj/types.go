package oj

const (
	ResultWT0 = 0
	ResultCI  = 2
	ResultRI  = 3
	ResultAC  = 4
	ResultPE  = 5
	ResultWA  = 6
	ResultTL  = 7
	ResultML  = 8
	ResultOL  = 9
	ResultRE  = 10
	ResultCE  = 11
	ResultTR  = 13
)

const MaxOutputBytes = 65536

var VerdictToCode = map[string]int{
	"AC":  ResultAC,
	"PE":  ResultPE,
	"PC":  ResultWA,
	"WA":  ResultWA,
	"TLE": ResultTL,
	"MLE": ResultML,
	"OLE": ResultOL,
	"RE":  ResultRE,
	"CE":  ResultCE,
}

var VerdictLabels = map[string]string{
	"AC":  "答案正确",
	"PE":  "格式错误",
	"PC":  "部分正确",
	"WA":  "答案错误",
	"TLE": "运行超时",
	"MLE": "内存超限",
	"OLE": "输出超限",
	"RE":  "运行时错误",
	"CE":  "编译错误",
}

type TestPair struct {
	Name   string   `json:"name,omitempty"`
	Input  string   `json:"input"`
	Output string   `json:"output"`
	Score  *float64 `json:"score,omitempty"`
}

type ProblemConfig struct {
	TimeLimitMs   int               `json:"timeLimitMs,omitempty"`
	MemoryLimitMb int               `json:"memoryLimitMb,omitempty"`
	JudgeMode     string            `json:"judgeMode,omitempty"`
	SampleInput   string            `json:"sampleInput,omitempty"`
	SampleOutput  string            `json:"sampleOutput,omitempty"`
	PrependCode   map[string]string `json:"prependCode,omitempty"`
	TemplateCode  map[string]string `json:"templateCode,omitempty"`
	AppendCode    map[string]string `json:"appendCode,omitempty"`
	TestCases     []TestPair        `json:"testCases,omitempty"`
}

type RuntimeInfo struct {
	Available bool   `json:"available"`
	Binary    string `json:"binary"`
	Version   string `json:"version"`
}

type QueueMetrics struct {
	ConcurrencyLimit int `json:"concurrencyLimit"`
	ActiveJobs       int `json:"activeJobs"`
	QueuedJobs       int `json:"queuedJobs"`
}

type HealthResponse struct {
	Status           string                 `json:"status"`
	Service          string                 `json:"service"`
	Engine           string                 `json:"engine"`
	Version          string                 `json:"version"`
	UptimeSec        int64                  `json:"uptimeSec"`
	ConcurrencyLimit int                    `json:"concurrencyLimit"`
	ActiveJobs       int                    `json:"activeJobs"`
	QueuedJobs       int                    `json:"queuedJobs"`
	Runtimes         map[string]RuntimeInfo `json:"runtimes"`
}

type RunRequest struct {
	Language      string         `json:"language"`
	Code          string         `json:"code"`
	Stdin         string         `json:"stdin"`
	TimeoutMs     *int           `json:"timeoutMs,omitempty"`
	MemoryLimitMb *int           `json:"memoryLimitMb,omitempty"`
	Config        *ProblemConfig `json:"config,omitempty"`
}

type SandboxRunResult struct {
	Ok               bool   `json:"ok"`
	Verdict          string `json:"verdict"`
	ResultCode       int    `json:"resultCode"`
	Stdout           string `json:"stdout"`
	Stderr           string `json:"stderr"`
	TimeMs           int64  `json:"timeMs"`
	MemoryKb         int64  `json:"memoryKb"`
	RuntimeAvailable bool   `json:"runtimeAvailable"`
	JudgedBy         string `json:"judgedBy,omitempty"`
}

type JudgeRequest struct {
	Stem            string         `json:"stem"`
	ReferenceAnswer string         `json:"referenceAnswer"`
	UserCode        string         `json:"userCode"`
	Language        string         `json:"language"`
	MaxScore        *float64       `json:"maxScore,omitempty"`
	Config          *ProblemConfig `json:"config,omitempty"`
}

type TestCaseResult struct {
	Index      int     `json:"index"`
	Name       string  `json:"name"`
	Status     string  `json:"status"`
	ResultCode int     `json:"resultCode"`
	Passed     bool    `json:"passed"`
	Score      float64 `json:"score"`
	MaxScore   float64 `json:"maxScore"`
	TimeMs     int64   `json:"timeMs"`
	MemoryKb   int64   `json:"memoryKb,omitempty"`
	Message    string  `json:"message"`
}

type JudgeResultPayload struct {
	Verdict     string           `json:"verdict"`
	ResultCode  int              `json:"resultCode"`
	PassRate    float64          `json:"passRate"`
	Score       float64          `json:"score"`
	MaxScore    float64          `json:"maxScore"`
	PassCount   int              `json:"passCount"`
	TotalCount  int              `json:"totalCount"`
	TimeMs      int64            `json:"timeMs"`
	MemoryKb    int64            `json:"memoryKb"`
	TestResults []TestCaseResult `json:"testResults"`
	Feedback    string           `json:"feedback"`
	JudgedBy    string           `json:"judgedBy,omitempty"`
}

type CompareResult struct {
	Status     string `json:"status"`
	ResultCode int    `json:"resultCode"`
	Detail     string `json:"detail"`
}

func NormalizeLanguage(raw string) string {
	switch raw {
	case "cpp", "c", "javascript", "typescript", "java":
		return raw
	default:
		return "python3"
	}
}
