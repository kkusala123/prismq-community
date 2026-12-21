package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"prismq/backend-go/internal/gateway"
)

func buildChildEnv(internalPort string) []string {
	out := make([]string, 0, len(os.Environ())+2)
	for _, kv := range os.Environ() {
		if strings.HasPrefix(kv, "PORT=") || strings.HasPrefix(kv, "INTERNAL_HOST=") {
			continue
		}
		out = append(out, kv)
	}
	out = append(out, "PORT="+internalPort, "INTERNAL_HOST=127.0.0.1")
	return out
}

func waitForUpstreamReady(url string, childExit <-chan error, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	client := &http.Client{Timeout: 1500 * time.Millisecond}
	for time.Now().Before(deadline) {
		select {
		case err := <-childExit:
			if err != nil {
				return fmt.Errorf("node worker exited before ready: %w", err)
			}
			return fmt.Errorf("node worker exited unexpectedly before ready")
		default:
		}
		resp, err := client.Get(url)
		if err == nil {
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return nil
			}
		}
		time.Sleep(150 * time.Millisecond)
	}
	return fmt.Errorf("timed out waiting for internal node worker at %s", url)
}

func main() {
	externalPort := strings.TrimSpace(os.Getenv("PORT"))
	if externalPort == "" {
		externalPort = "3000"
	}
	internalPort := strings.TrimSpace(os.Getenv("INTERNAL_PORT"))
	if internalPort == "" {
		internalPort = "3001"
	}
	workDir, err := os.Getwd()
	if err != nil {
		workDir = "/app"
	}
	nodeEntry := filepath.Join(workDir, "dist", "server", "index.js")
	upstreamURL := "http://127.0.0.1:" + internalPort

	// Start internal Node worker
	child := exec.Command("node", nodeEntry)
	child.Dir = workDir
	child.Env = buildChildEnv(internalPort)
	child.Stdout = os.Stdout
	child.Stderr = os.Stderr
	if err := child.Start(); err != nil {
		log.Fatalf("[ksb-gateway] Failed to start internal Node worker: %v", err)
	}

	childExit := make(chan error, 1)
	go func() {
		childExit <- child.Wait()
	}()

	if err := waitForUpstreamReady(upstreamURL+"/api/health", childExit, 35*time.Second); err != nil {
		_ = child.Process.Kill()
		log.Fatalf("[ksb-gateway] %v", err)
	}

	gw, err := gateway.New(gateway.Config{
		UpstreamURL:     upstreamURL,
		ClientDistDir:   filepath.Join(workDir, "dist", "client"),
		PublicDir:       filepath.Join(workDir, "public"),
		MediaCacheBytes: 32 * 1024 * 1024,
		MediaMaxItem:    4 * 1024 * 1024,
	})
	if err != nil {
		_ = child.Process.Signal(syscall.SIGTERM)
		log.Fatalf("[ksb-gateway] Failed to init gateway: %v", err)
	}

	srv := &http.Server{
		Addr:              "0.0.0.0:" + externalPort,
		Handler:           gw,
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       65 * time.Second,
	}

	go func() {
		log.Printf("[ksb-gateway] Go edge gateway listening on http://0.0.0.0:%s -> %s", externalPort, upstreamURL)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Printf("[ksb-gateway] HTTP listen error: %v", err)
			_ = child.Process.Signal(syscall.SIGTERM)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	select {
	case sig := <-sigCh:
		log.Printf("[ksb-gateway] Received %s, shutting down gracefully...", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		_ = srv.Shutdown(ctx)
		cancel()
		_ = child.Process.Signal(syscall.SIGTERM)
		select {
		case <-childExit:
		case <-time.After(8 * time.Second):
			_ = child.Process.Kill()
		}
	case err := <-childExit:
		log.Printf("[ksb-gateway] Internal Node worker exited unexpectedly: %v", err)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_ = srv.Shutdown(ctx)
		cancel()
		os.Exit(1)
	}
}
