package gateway

import (
	"bytes"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

const defaultCSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'"

var (
	scannerProbePathRe = regexp.MustCompile(`(?i)(?:^|\/)(?:\.env(?:\.|$)|\.git(?:\/|$)|\.svn(?:\/|$)|\.hg(?:\/|$)|\.aws(?:\/|$)|\.ssh(?:\/|$)|wp-login\.php|wp-admin(?:\/|$)|xmlrpc\.php|phpmyadmin(?:\/|$)|pma(?:\/|$)|adminer\.php|cgi-bin(?:\/|$)|vendor\/phpunit)`)
	scannerProbeExtRe  = regexp.MustCompile(`(?i)\.(?:php|phtml|asp|aspx|jsp|jspx|cgi|pl|bak|sql|sqlite|env)$`)
	antiCrawlerBotUARe = regexp.MustCompile(`(?i)(?:python-requests|python-urllib|aiohttp|httpx|scrapy|curl\/|wget\/|go-http-client|headlesschrome|phantomjs|selenium|playwright|puppeteer|node-fetch|axios\/|postmanruntime|insomnia|libwww-perl|bytespider|gptbot|ccbot|claudebot|semrushbot|ahrefsbot|mj12bot|dotbot|petalbot|yandexbot|baiduspider|bingbot|googlebot)`)
	officialClientUARe = regexp.MustCompile(`(?i)PrismQAndroid\/|MicroMessenger`)
	mediaGetPathRe     = regexp.MustCompile(`^/api/media/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$`)
)

type Config struct {
	UpstreamURL      string
	ClientDistDir    string
	PublicDir        string
	MediaCacheBytes  int64
	MediaMaxItem     int64
	DisableRateLimit bool
}

type Gateway struct {
	upstreamURL *url.URL
	proxy       *httputil.ReverseProxy
	httpClient  *http.Client
	mediaCache  *MediaLRUCache
	static      *staticServer

	disableRateLimit bool
	shareLimiter     *RateLimiter
	banksLimiter     *RateLimiter
	globalLimiter    *RateLimiter

	nativeMu     sync.RWMutex
	nativeRoutes map[string]http.Handler
}

func New(cfg Config) (*Gateway, error) {
	u, err := url.Parse(cfg.UpstreamURL)
	if err != nil {
		return nil, err
	}

	transport := &http.Transport{
		Proxy:               http.ProxyFromEnvironment,
		MaxIdleConns:        128,
		MaxIdleConnsPerHost: 64,
		IdleConnTimeout:     65 * time.Second,
		DialContext: (&net.Dialer{
			Timeout:   5 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
	}

	proxy := &httputil.ReverseProxy{
		Transport:     transport,
		FlushInterval: -1, // Zero-buffering for SSE (/events)
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(u)
			pr.Out.Host = pr.In.Host
			// Preserve original X-Forwarded-For verbatim for Node TRUST_PROXY=1
			if xff := pr.In.Header.Values("X-Forwarded-For"); len(xff) > 0 {
				pr.Out.Header["X-Forwarded-For"] = append([]string(nil), xff...)
			} else if ip := remoteIPOnly(pr.In.RemoteAddr); ip != "" {
				pr.Out.Header.Set("X-Forwarded-For", ip)
			}
			if proto := pr.In.Header.Get("X-Forwarded-Proto"); proto != "" {
				pr.Out.Header.Set("X-Forwarded-Proto", proto)
			}
			if fhost := pr.In.Header.Get("X-Forwarded-Host"); fhost != "" {
				pr.Out.Header.Set("X-Forwarded-Host", fhost)
			}
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"error":"Upstream service unavailable"}`))
		},
	}

	disableRL := cfg.DisableRateLimit ||
		strings.EqualFold(os.Getenv("DISABLE_RATE_LIMIT"), "true") ||
		strings.EqualFold(os.Getenv("NODE_ENV"), "test")

	return &Gateway{
		upstreamURL: u,
		proxy:       proxy,
		httpClient: &http.Client{
			Transport: transport,
			Timeout:   15 * time.Second,
		},
		mediaCache:       NewMediaLRUCache(cfg.MediaCacheBytes, cfg.MediaMaxItem),
		static:           newStaticServer(cfg.ClientDistDir, cfg.PublicDir),
		disableRateLimit: disableRL,
		shareLimiter:     NewRateLimiter("api:share:antiscrape", 45, 60*time.Second, "分享链接访问过于频繁，请稍后再试"),
		banksLimiter:     NewRateLimiter("api:banks:antiscrape", 150, 60*time.Second, "题库接口访问过于频繁，请稍后再试"),
		globalLimiter:    NewRateLimiter("api:global", 600, 60*time.Second, "请求过于频繁，请稍后再试"),
		nativeRoutes:     make(map[string]http.Handler),
	}, nil
}

// RegisterNativeRoute mounts a native Go HTTP handler for Phase 2+ Strangler-Fig migration.
func (g *Gateway) RegisterNativeRoute(prefix string, h http.Handler) {
	g.nativeMu.Lock()
	g.nativeRoutes[prefix] = h
	g.nativeMu.Unlock()
}

func remoteIPOnly(addr string) string {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return strings.TrimSpace(addr)
	}
	return host
}

func extractClientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		parts := strings.Split(xff, ",")
		if last := strings.TrimSpace(parts[len(parts)-1]); last != "" {
			return last
		}
	}
	if ip := remoteIPOnly(r.RemoteAddr); ip != "" {
		return ip
	}
	return "unknown"
}

func applySecurityHeaders(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
	w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
	w.Header().Set("Content-Security-Policy", defaultCSP)
	if strings.HasPrefix(r.URL.Path, "/api") {
		w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
	}
	fproto := strings.ToLower(strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Proto"), ",")[0]))
	if r.TLS != nil || fproto == "https" {
		w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
	}
}

func isScannerProbe(reqPath string) bool {
	return scannerProbePathRe.MatchString(reqPath) || scannerProbeExtRe.MatchString(reqPath)
}

func isPotentialBotForMedia(r *http.Request) bool {
	ua := strings.TrimSpace(r.Header.Get("User-Agent"))
	if officialClientUARe.MatchString(ua) {
		return false
	}
	if ua == "" {
		return strings.TrimSpace(r.Header.Get("X-PrismQ-Client")) == ""
	}
	return antiCrawlerBotUARe.MatchString(ua)
}

func (g *Gateway) handleHealth(w http.ResponseWriter, r *http.Request) {
	target := g.upstreamURL.String() + "/api/health"
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, target, nil)
	if err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte(`{"status":"error","error":"upstream request build failed"}`))
		return
	}
	resp, err := g.httpClient.Do(req)
	if err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte(`{"status":"error","error":"upstream health unreachable"}`))
		return
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(resp.StatusCode)
		_, _ = w.Write(body)
		return
	}

	stats := g.mediaCache.Stats()
	payload["gateway"] = map[string]any{
		"name":              "ksb-gateway-go",
		"version":           "1.0.0",
		"mediaCacheEntries": stats.Entries,
		"mediaCacheBytes":   stats.Bytes,
		"mediaCacheHits":    stats.Hits,
		"mediaCacheMisses":  stats.Misses,
	}

	out, _ := json.Marshal(payload)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(out)
}

func (g *Gateway) handleMediaGet(w http.ResponseWriter, r *http.Request, id string) bool {
	if r.Method != http.MethodGet || isPotentialBotForMedia(r) {
		return false // Let Node enforce anti-crawler 403 + security_events audit
	}

	if cached, ok := g.mediaCache.Get(id); ok {
		w.Header().Set("Content-Type", cached.ContentType)
		if cached.CacheControl != "" {
			w.Header().Set("Cache-Control", cached.CacheControl)
		} else {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		w.Header().Set("X-PrismQ-Media-Cache", "HIT")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(cached.Body)
		return true
	}

	target := g.upstreamURL.String() + r.URL.RequestURI()
	upReq, err := http.NewRequestWithContext(r.Context(), http.MethodGet, target, nil)
	if err != nil {
		return false
	}
	for _, h := range []string{"User-Agent", "Accept", "X-PrismQ-Client", "X-Forwarded-For", "X-Forwarded-Proto", "X-Forwarded-Host"} {
		if v := r.Header.Get(h); v != "" {
			upReq.Header.Set(h, v)
		}
	}
	if upReq.Header.Get("X-Forwarded-For") == "" {
		upReq.Header.Set("X-Forwarded-For", extractClientIP(r))
	}

	resp, err := g.httpClient.Do(upReq)
	if err != nil {
		return false
	}
	defer resp.Body.Close()

	ctype := resp.Header.Get("Content-Type")
	cc := resp.Header.Get("Cache-Control")
	if resp.StatusCode == http.StatusOK && strings.HasPrefix(strings.ToLower(ctype), "image/") {
		limited := io.LimitReader(resp.Body, g.mediaCache.maxItem+1)
		buf, readErr := io.ReadAll(limited)
		if readErr == nil && int64(len(buf)) <= g.mediaCache.maxItem {
			g.mediaCache.Set(id, CachedMedia{
				ContentType:  ctype,
				CacheControl: cc,
				Body:         buf,
			})
			w.Header().Set("Content-Type", ctype)
			if cc != "" {
				w.Header().Set("Cache-Control", cc)
			}
			w.Header().Set("X-PrismQ-Media-Cache", "MISS")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(buf)
			return true
		}
		// Item exceeded cache limit: stream remainder directly
		w.Header().Set("Content-Type", ctype)
		if cc != "" {
			w.Header().Set("Cache-Control", cc)
		}
		w.Header().Set("X-PrismQ-Media-Cache", "BYPASS")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(buf)
		_, _ = io.Copy(w, resp.Body)
		return true
	}

	for k, vals := range resp.Header {
		if strings.EqualFold(k, "Content-Length") || strings.EqualFold(k, "Transfer-Encoding") {
			continue
		}
		for _, v := range vals {
			w.Header().Add(k, v)
		}
	}
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, resp.Body)
	return true
}

func (g *Gateway) matchNativeRoute(reqPath string) http.Handler {
	g.nativeMu.RLock()
	defer g.nativeMu.RUnlock()
	for prefix, h := range g.nativeRoutes {
		if strings.HasPrefix(reqPath, prefix) {
			return h
		}
	}
	return nil
}

func (g *Gateway) checkRateLimits(w http.ResponseWriter, r *http.Request) bool {
	if g.disableRateLimit {
		return true
	}
	p := r.URL.Path
	if !strings.HasPrefix(p, "/api") {
		return true
	}
	if p == "/api/health" || strings.HasSuffix(p, "/events") {
		return true
	}
	clientIP := extractClientIP(r)
	if strings.HasPrefix(p, "/api/share") && !g.shareLimiter.Allow(clientIP, w) {
		return false
	}
	if strings.HasPrefix(p, "/api/banks") && !g.banksLimiter.Allow(clientIP, w) {
		return false
	}
	return g.globalLimiter.Allow(clientIP, w)
}

func (g *Gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	applySecurityHeaders(w, r)
	reqPath := r.URL.Path

	// Always pass scanner probe paths through to Node so security_events audit stays intact
	if isScannerProbe(reqPath) {
		g.proxy.ServeHTTP(w, r)
		return
	}

	if strings.HasPrefix(reqPath, "/api") {
		if reqPath == "/api/health" && r.Method == http.MethodGet {
			g.handleHealth(w, r)
			return
		}
		if !g.checkRateLimits(w, r) {
			return
		}
		if m := mediaGetPathRe.FindStringSubmatch(reqPath); len(m) == 2 {
			if g.handleMediaGet(w, r, strings.ToLower(m[1])) {
				return
			}
		}
		if h := g.matchNativeRoute(reqPath); h != nil {
			h.ServeHTTP(w, r)
			return
		}
		g.proxy.ServeHTTP(w, r)
		return
	}

	if strings.HasPrefix(reqPath, "/s/") || reqPath == "/s" {
		g.proxy.ServeHTTP(w, r)
		return
	}

	if g.static.tryServe(w, r) {
		return
	}

	// Unmatched non-GET static request falls through to Node
	g.proxy.ServeHTTP(w, r)
}

var _ = bytes.Buffer{}
