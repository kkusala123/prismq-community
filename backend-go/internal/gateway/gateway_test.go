package gateway

import (
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMediaLRUCacheEviction(t *testing.T) {
	c := NewMediaLRUCache(10, 8)
	if !c.Set("a", CachedMedia{ContentType: "image/png", Body: []byte("123456")}) {
		t.Fatalf("expected insert a to succeed")
	}
	if !c.Set("b", CachedMedia{ContentType: "image/png", Body: []byte("abcdef")}) {
		t.Fatalf("expected insert b to succeed")
	}
	if _, ok := c.Get("a"); ok {
		t.Fatalf("expected a to be evicted")
	}
	if _, ok := c.Get("b"); !ok {
		t.Fatalf("expected b to stay cached")
	}
	stats := c.Stats()
	if stats.Hits != 1 || stats.Misses != 1 {
		t.Fatalf("unexpected stats: %+v", stats)
	}
}

func TestGatewayMediaCacheBotBypassHealthAndStatic(t *testing.T) {
	tmp := t.TempDir()
	assetsDir := filepath.Join(tmp, "dist", "assets")
	if err := os.MkdirAll(assetsDir, 0755); err != nil {
		t.Fatal(err)
	}
	jsBody := strings.Repeat("console.log('prismq');", 30)
	_ = os.WriteFile(filepath.Join(assetsDir, "app.js"), []byte(jsBody), 0644)
	_ = os.WriteFile(filepath.Join(tmp, "dist", "index.html"), []byte("<!doctype html><html><body>OK</body></html>"), 0644)

	var mediaHits int
	var botReachedNode bool
	var sseReachedNode bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/health":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"status":"ok","dbEngine":"postgres"}`))
		case "/api/media/11111111-1111-1111-1111-111111111111":
			if strings.Contains(strings.ToLower(r.Header.Get("User-Agent")), "curl/") {
				botReachedNode = true
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"error":"crawler blocked"}`))
				return
			}
			mediaHits++
			w.Header().Set("Content-Type", "image/png")
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			_, _ = w.Write([]byte("PNGDATA"))
		case "/api/events":
			sseReachedNode = true
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("data: ok\n\n"))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	gw, err := New(Config{
		UpstreamURL:      upstream.URL,
		ClientDistDir:    filepath.Join(tmp, "dist"),
		PublicDir:        filepath.Join(tmp, "public"),
		DisableRateLimit: true,
	})
	if err != nil {
		t.Fatal(err)
	}

	// 1. Health merges gateway metadata
	hRec := httptest.NewRecorder()
	gw.ServeHTTP(hRec, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	var hMap map[string]any
	if err := json.Unmarshal(hRec.Body.Bytes(), &hMap); err != nil {
		t.Fatal(err)
	}
	gwInfo, ok := hMap["gateway"].(map[string]any)
	if !ok || gwInfo["name"] != "ksb-gateway-go" {
		t.Fatalf("expected gateway metadata in /api/health, got %+v", hMap)
	}

	// 2. Media cache MISS -> HIT
	mReq1 := httptest.NewRequest(http.MethodGet, "/api/media/11111111-1111-1111-1111-111111111111", nil)
	mReq1.Header.Set("User-Agent", "Mozilla/5.0")
	mRec1 := httptest.NewRecorder()
	gw.ServeHTTP(mRec1, mReq1)
	if mRec1.Header().Get("X-PrismQ-Media-Cache") != "MISS" || mediaHits != 1 {
		t.Fatalf("expected MISS with 1 upstream hit, got header=%q hits=%d", mRec1.Header().Get("X-PrismQ-Media-Cache"), mediaHits)
	}

	mReq2 := httptest.NewRequest(http.MethodGet, "/api/media/11111111-1111-1111-1111-111111111111", nil)
	mReq2.Header.Set("User-Agent", "Mozilla/5.0")
	mRec2 := httptest.NewRecorder()
	gw.ServeHTTP(mRec2, mReq2)
	if mRec2.Header().Get("X-PrismQ-Media-Cache") != "HIT" || mediaHits != 1 {
		t.Fatalf("expected HIT with still 1 upstream hit, got header=%q hits=%d", mRec2.Header().Get("X-PrismQ-Media-Cache"), mediaHits)
	}

	// 3. Crawler UA must bypass Go cache and hit Node
	botReq := httptest.NewRequest(http.MethodGet, "/api/media/11111111-1111-1111-1111-111111111111", nil)
	botReq.Header.Set("User-Agent", "curl/8.0")
	botRec := httptest.NewRecorder()
	gw.ServeHTTP(botRec, botReq)
	if !botReachedNode || botRec.Code != http.StatusForbidden {
		t.Fatalf("expected bot UA to hit Node and receive 403, got reached=%v code=%d", botReachedNode, botRec.Code)
	}

	// 4. Static asset gzip + immutable
	aReq := httptest.NewRequest(http.MethodGet, "/assets/app.js", nil)
	aReq.Header.Set("Accept-Encoding", "gzip")
	aRec := httptest.NewRecorder()
	gw.ServeHTTP(aRec, aReq)
	if aRec.Header().Get("Content-Encoding") != "gzip" || !strings.Contains(aRec.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("expected gzip + immutable on /assets/app.js, got headers=%v", aRec.Header())
	}
	gz, err := gzip.NewReader(aRec.Body)
	if err != nil {
		t.Fatal(err)
	}
	unzipped, _ := io.ReadAll(gz)
	_ = gz.Close()
	if string(unzipped) != jsBody {
		t.Fatalf("gunzipped asset mismatch")
	}

	// 5. SPA fallback
	sRec := httptest.NewRecorder()
	gw.ServeHTTP(sRec, httptest.NewRequest(http.MethodGet, "/banks/some-id", nil))
	if sRec.Code != http.StatusOK || !strings.Contains(sRec.Body.String(), "OK") {
		t.Fatalf("expected SPA fallback 200, got %d %q", sRec.Code, sRec.Body.String())
	}

	// 6. SSE passthrough
	sseRec := httptest.NewRecorder()
	gw.ServeHTTP(sseRec, httptest.NewRequest(http.MethodGet, "/api/events", nil))
	if !sseReachedNode || !strings.Contains(sseRec.Body.String(), "data: ok") {
		t.Fatalf("expected SSE passthrough")
	}
}

func TestGatewayRateLimit(t *testing.T) {
	rl := NewRateLimiter("test", 2, 60_000_000_000, "too many")
	w1 := httptest.NewRecorder()
	w2 := httptest.NewRecorder()
	w3 := httptest.NewRecorder()
	if !rl.Allow("1.2.3.4", w1) || !rl.Allow("1.2.3.4", w2) {
		t.Fatalf("first two requests should pass")
	}
	if rl.Allow("1.2.3.4", w3) || w3.Code != http.StatusTooManyRequests {
		t.Fatalf("third request should return 429, got %d", w3.Code)
	}
}
