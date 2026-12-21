package oj

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
)

const MaxBodyBytes = 256 * 1024

type Server struct {
	runner  *Runner
	token   string
	version string
}

func NewServer(runner *Runner, token string, version string) *Server {
	if strings.TrimSpace(version) == "" {
		version = "2.0.0"
	}
	return &Server{
		runner:  runner,
		token:   strings.TrimSpace(token),
		version: strings.TrimSpace(version),
	}
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	data, err := json.Marshal(payload)
	if err != nil {
		data = []byte(`{"error":"Internal serialization error"}`)
		status = http.StatusInternalServerError
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

func tokensEqualConstantTime(expected, provided string) bool {
	ha := sha256.Sum256([]byte(expected))
	hb := sha256.Sum256([]byte(provided))
	return subtle.ConstantTimeCompare(ha[:], hb[:]) == 1
}

func extractAuthToken(r *http.Request) string {
	if t := strings.TrimSpace(r.Header.Get("x-oj-token")); t != "" {
		return t
	}
	auth := r.Header.Get("Authorization")
	if len(auth) > 7 && strings.EqualFold(auth[:7], "Bearer ") {
		return strings.TrimSpace(auth[7:])
	}
	return ""
}

func readJSONObject(r *http.Request, dst any) (int, error) {
	limited := io.LimitReader(r.Body, MaxBodyBytes+1)
	raw, err := io.ReadAll(limited)
	if err != nil {
		return http.StatusBadRequest, err
	}
	if len(raw) > MaxBodyBytes {
		return http.StatusRequestEntityTooLarge, errors.New("Payload exceeds maximum limit")
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return http.StatusOK, nil
	}
	if !strings.HasPrefix(trimmed, "{") {
		return http.StatusBadRequest, errors.New("JSON root must be an object")
	}
	if err := json.Unmarshal([]byte(trimmed), dst); err != nil {
		return http.StatusBadRequest, errors.New("Malformed JSON body")
	}
	return http.StatusOK, nil
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	urlPath := r.URL.Path
	method := strings.ToUpper(r.Method)

	if method == http.MethodGet && urlPath == "/health" {
		q := s.runner.QueueMetrics()
		writeJSON(w, http.StatusOK, HealthResponse{
			Status:           "ok",
			Service:          "kaoshibao-oj",
			Engine:           s.runner.EngineName(),
			Version:          s.version,
			UptimeSec:        s.runner.UptimeSec(),
			ConcurrencyLimit: q.ConcurrencyLimit,
			ActiveJobs:       q.ActiveJobs,
			QueuedJobs:       q.QueuedJobs,
			Runtimes:         s.runner.DetectRuntimes(false),
		})
		return
	}

	if strings.HasPrefix(urlPath, "/v1/") && s.token != "" {
		provided := extractAuthToken(r)
		if provided == "" || !tokensEqualConstantTime(s.token, provided) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Unauthorized OJ token"})
			return
		}
	}

	if method == http.MethodPost && urlPath == "/v1/run" {
		var req RunRequest
		if status, err := readJSONObject(r, &req); err != nil {
			writeJSON(w, status, map[string]string{"error": err.Error()})
			return
		}
		if len(req.Code) > 60000 {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "Code length exceeds 60KB limit"})
			return
		}
		res := s.runner.RunCode(r.Context(), req)
		writeJSON(w, http.StatusOK, res)
		return
	}

	if method == http.MethodPost && urlPath == "/v1/judge" {
		var req JudgeRequest
		if status, err := readJSONObject(r, &req); err != nil {
			writeJSON(w, status, map[string]string{"error": err.Error()})
			return
		}
		if len(req.UserCode) > 60000 {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "Submission code length exceeds 60KB limit"})
			return
		}
		res := s.runner.JudgeSubmission(r.Context(), req)
		writeJSON(w, http.StatusOK, res)
		return
	}

	writeJSON(w, http.StatusNotFound, map[string]string{"error": "Not Found"})
}
