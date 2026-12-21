package gateway

import (
	"math"
	"net/http"
	"strconv"
	"sync"
	"time"
)

type rateBucket struct {
	count   int
	resetAt time.Time
}

type RateLimiter struct {
	mu      sync.Mutex
	buckets map[string]*rateBucket
	window  time.Duration
	max     int
	prefix  string
	message string
}

func NewRateLimiter(prefix string, max int, window time.Duration, message string) *RateLimiter {
	rl := &RateLimiter{
		buckets: make(map[string]*rateBucket),
		window:  window,
		max:     max,
		prefix:  prefix,
		message: message,
	}
	go rl.cleanupLoop()
	return rl
}

func (rl *RateLimiter) cleanupLoop() {
	interval := rl.window
	if interval < 30*time.Second {
		interval = 30 * time.Second
	} else if interval > 5*time.Minute {
		interval = 5 * time.Minute
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for now := range ticker.C {
		rl.mu.Lock()
		for k, b := range rl.buckets {
			if !b.resetAt.After(now) {
				delete(rl.buckets, k)
			}
		}
		rl.mu.Unlock()
	}
}

func (rl *RateLimiter) Allow(clientIP string, w http.ResponseWriter) bool {
	now := time.Now()
	key := rl.prefix + ":" + clientIP

	rl.mu.Lock()
	b, ok := rl.buckets[key]
	if !ok || !b.resetAt.After(now) {
		b = &rateBucket{count: 1, resetAt: now.Add(rl.window)}
		rl.buckets[key] = b
	} else {
		b.count++
	}
	count := b.count
	resetAt := b.resetAt
	rl.mu.Unlock()

	rem := rl.max - count
	if rem < 0 {
		rem = 0
	}
	w.Header().Set("X-RateLimit-Limit", strconv.Itoa(rl.max))
	w.Header().Set("X-RateLimit-Remaining", strconv.Itoa(rem))

	if count > rl.max {
		retrySec := int(math.Ceil(time.Until(resetAt).Seconds()))
		if retrySec < 1 {
			retrySec = 1
		}
		w.Header().Set("Retry-After", strconv.Itoa(retrySec))
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"error":` + strconv.Quote(rl.message) + `}`))
		return false
	}
	return true
}
