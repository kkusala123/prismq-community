package gateway

import (
	"compress/gzip"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

var gzipExts = map[string]bool{
	".js":   true,
	".mjs":  true,
	".css":  true,
	".html": true,
	".svg":  true,
	".json": true,
	".txt":  true,
	".xml":  true,
}

type staticServer struct {
	clientDistDir string
	publicDir     string
	assetsDir     string
}

func newStaticServer(clientDistDir, publicDir string) *staticServer {
	return &staticServer{
		clientDistDir: filepath.Clean(clientDistDir),
		publicDir:     filepath.Clean(publicDir),
		assetsDir:     filepath.Join(filepath.Clean(clientDistDir), "assets"),
	}
}

func safeJoin(root, rel string) (string, bool) {
	cleaned := filepath.Clean("/" + rel)
	target := filepath.Join(root, strings.TrimPrefix(cleaned, "/"))
	rootWithSep := root + string(os.PathSeparator)
	if target != root && !strings.HasPrefix(target, rootWithSep) {
		return "", false
	}
	info, err := os.Stat(target)
	if err != nil || info.IsDir() {
		return "", false
	}
	return target, true
}

func acceptsGzip(r *http.Request) bool {
	return strings.Contains(strings.ToLower(r.Header.Get("Accept-Encoding")), "gzip")
}

func setStaticCacheHeader(w http.ResponseWriter, filePath string, isAsset bool) {
	if isAsset {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		return
	}
	base := strings.ToLower(filepath.Base(filePath))
	if base == "index.html" || base == "sw.js" {
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=3600")
	}
}

func serveFileMaybeGzip(w http.ResponseWriter, r *http.Request, fullPath string, isAsset bool) bool {
	f, err := os.Open(fullPath)
	if err != nil {
		return false
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil || info.IsDir() {
		return false
	}

	ext := strings.ToLower(filepath.Ext(fullPath))
	ctype := mime.TypeByExtension(ext)
	if ctype == "" {
		switch ext {
		case ".js", ".mjs":
			ctype = "application/javascript; charset=utf-8"
		case ".css":
			ctype = "text/css; charset=utf-8"
		case ".json":
			ctype = "application/json; charset=utf-8"
		case ".html":
			ctype = "text/html; charset=utf-8"
		case ".svg":
			ctype = "image/svg+xml"
		case ".woff2":
			ctype = "font/woff2"
		}
	}
	if ctype != "" {
		w.Header().Set("Content-Type", ctype)
	}
	setStaticCacheHeader(w, fullPath, isAsset)

	if r.Method == http.MethodGet && gzipExts[ext] && info.Size() >= 256 && acceptsGzip(r) {
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Vary", "Accept-Encoding")
		w.Header().Del("Content-Length")
		w.WriteHeader(http.StatusOK)
		gz, err := gzip.NewWriterLevel(w, gzip.DefaultCompression)
		if err != nil {
			_, _ = io.Copy(w, f)
			return true
		}
		_, _ = io.Copy(gz, f)
		_ = gz.Close()
		return true
	}

	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
	return true
}

func (s *staticServer) tryServe(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	reqPath := r.URL.Path

	if strings.HasPrefix(reqPath, "/assets/") {
		rel := strings.TrimPrefix(reqPath, "/assets/")
		if full, ok := safeJoin(s.assetsDir, rel); ok {
			return serveFileMaybeGzip(w, r, full, true)
		}
		return false
	}

	if reqPath != "/" {
		if full, ok := safeJoin(s.clientDistDir, reqPath); ok {
			return serveFileMaybeGzip(w, r, full, false)
		}
		if full, ok := safeJoin(s.publicDir, reqPath); ok {
			return serveFileMaybeGzip(w, r, full, false)
		}
	}

	// SPA fallback
	indexPath := filepath.Join(s.clientDistDir, "index.html")
	if info, err := os.Stat(indexPath); err == nil && !info.IsDir() {
		return serveFileMaybeGzip(w, r, indexPath, false)
	}

	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("PrismQ (棱题) API Server is running. Build client via `npm run build` or run Vite dev server."))
	return true
}
