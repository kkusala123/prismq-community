package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"prismq/backend-go/internal/oj"
)

func main() {
	port := strings.TrimSpace(os.Getenv("OJ_PORT"))
	if port == "" {
		port = "3080"
	}
	token := strings.TrimSpace(os.Getenv("OJ_JUDGE_TOKEN"))

	runner := oj.NewRunner()
	handler := oj.NewServer(runner, token, "2.0.0")

	srv := &http.Server{
		Addr:              "0.0.0.0:" + port,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       65 * time.Second,
	}

	go func() {
		log.Printf("[kaoshibao-oj] Go+C++ sandbox listening on http://0.0.0.0:%s (engine=%s, concurrency=%d)",
			port, runner.EngineName(), runner.QueueMetrics().ConcurrencyLimit)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("[kaoshibao-oj] Fatal listen error: %v", err)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	sig := <-sigCh
	log.Printf("[kaoshibao-oj] Received %s, shutting down gracefully...", sig)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}
