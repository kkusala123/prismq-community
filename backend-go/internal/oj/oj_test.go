package oj

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCompareZoj(t *testing.T) {
	ac := CompareZoj("hello  \nworld\n\n", "hello\r\nworld")
	if ac.Status != "AC" || ac.ResultCode != ResultAC {
		t.Fatalf("expected AC, got %+v", ac)
	}

	pe := CompareZoj("1 2\n3 4", "12\n3 4")
	if pe.Status != "PE" || pe.ResultCode != ResultPE {
		t.Fatalf("expected PE, got %+v", pe)
	}

	wa := CompareZoj("alpha\nbeta", "alpha\ngamma")
	if wa.Status != "WA" || wa.ResultCode != ResultWA || !strings.Contains(wa.Detail, "第 2 行") {
		t.Fatalf("expected WA on line 2, got %+v", wa)
	}
}

func TestSafetyAndAssemble(t *testing.T) {
	if msg := CheckCodeSafety("import os\nos.system('id')"); msg == "" {
		t.Fatalf("expected safety block for os.system")
	}
	if msg := CheckCodeSafety("int main() { return 0; }"); msg != "" {
		t.Fatalf("unexpected safety block: %s", msg)
	}

	src := AssembleSource("solve()", "python3", &ProblemConfig{
		PrependCode: map[string]string{"python3": "import sys"},
		AppendCode:  map[string]string{"python3": "print('done')"},
	})
	if src != "import sys\n\nsolve()\n\nprint('done')" {
		t.Fatalf("unexpected assembled source: %q", src)
	}
}

func TestServerAuthAndLimits(t *testing.T) {
	srv := NewServer(NewRunner(), "secret-token-123", "2.0.0")

	// Health check
	hReq := httptest.NewRequest(http.MethodGet, "/health", nil)
	hRec := httptest.NewRecorder()
	srv.ServeHTTP(hRec, hReq)
	if hRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /health, got %d", hRec.Code)
	}
	var hResp HealthResponse
	if err := json.Unmarshal(hRec.Body.Bytes(), &hResp); err != nil {
		t.Fatalf("invalid health json: %v", err)
	}
	if hResp.Service != "kaoshibao-oj" || hResp.Status != "ok" {
		t.Fatalf("unexpected health response: %+v", hResp)
	}

	// Unauthorized
	uReq := httptest.NewRequest(http.MethodPost, "/v1/run", bytes.NewBufferString(`{"language":"javascript","code":"console.log(1)"}`))
	uRec := httptest.NewRecorder()
	srv.ServeHTTP(uRec, uReq)
	if uRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", uRec.Code)
	}

	// Oversized code > 60KB
	bigBody, _ := json.Marshal(map[string]string{
		"language": "python3",
		"code":     strings.Repeat("a", 61000),
	})
	bReq := httptest.NewRequest(http.MethodPost, "/v1/run", bytes.NewReader(bigBody))
	bReq.Header.Set("x-oj-token", "secret-token-123")
	bRec := httptest.NewRecorder()
	srv.ServeHTTP(bRec, bReq)
	if bRec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for >60KB code, got %d", bRec.Code)
	}

	// Authorized safety check (does not require external compilers)
	sReq := httptest.NewRequest(http.MethodPost, "/v1/run", bytes.NewBufferString(`{"language":"python3","code":"import os\nos.system('ls')"}`))
	sReq.Header.Set("Authorization", "Bearer secret-token-123")
	sRec := httptest.NewRecorder()
	srv.ServeHTTP(sRec, sReq)
	if sRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on safety check run, got %d", sRec.Code)
	}
	var sResp SandboxRunResult
	_ = json.Unmarshal(sRec.Body.Bytes(), &sResp)
	if sResp.Verdict != "RE" || sResp.JudgedBy != "kaoshibao-oj" {
		t.Fatalf("expected RE safety verdict, got %+v", sResp)
	}
}
