package gateway

import (
	"container/list"
	"sync"
	"sync/atomic"
)

type CachedMedia struct {
	ContentType  string
	CacheControl string
	Body         []byte
}

type CacheStats struct {
	Entries int64 `json:"mediaCacheEntries"`
	Bytes   int64 `json:"mediaCacheBytes"`
	Hits    int64 `json:"mediaCacheHits"`
	Misses  int64 `json:"mediaCacheMisses"`
}

type cacheEntry struct {
	key   string
	value CachedMedia
	size  int64
}

type MediaLRUCache struct {
	mu       sync.Mutex
	maxBytes int64
	maxItem  int64
	curBytes int64
	items    map[string]*list.Element
	order    *list.List
	hits     int64
	misses   int64
}

func NewMediaLRUCache(maxBytes, maxItemBytes int64) *MediaLRUCache {
	if maxBytes <= 0 {
		maxBytes = 32 * 1024 * 1024
	}
	if maxItemBytes <= 0 {
		maxItemBytes = 4 * 1024 * 1024
	}
	return &MediaLRUCache{
		maxBytes: maxBytes,
		maxItem:  maxItemBytes,
		items:    make(map[string]*list.Element),
		order:    list.New(),
	}
}

func (c *MediaLRUCache) Get(key string) (CachedMedia, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.items[key]; ok {
		c.order.MoveToFront(el)
		atomic.AddInt64(&c.hits, 1)
		return el.Value.(*cacheEntry).value, true
	}
	atomic.AddInt64(&c.misses, 1)
	return CachedMedia{}, false
}

func (c *MediaLRUCache) Set(key string, val CachedMedia) bool {
	size := int64(len(val.Body))
	if size <= 0 || size > c.maxItem || size > c.maxBytes {
		return false
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	if el, ok := c.items[key]; ok {
		old := el.Value.(*cacheEntry)
		c.curBytes -= old.size
		old.value = val
		old.size = size
		c.curBytes += size
		c.order.MoveToFront(el)
	} else {
		entry := &cacheEntry{key: key, value: val, size: size}
		el := c.order.PushFront(entry)
		c.items[key] = el
		c.curBytes += size
	}

	for c.curBytes > c.maxBytes && c.order.Len() > 0 {
		tail := c.order.Back()
		if tail == nil {
			break
		}
		entry := tail.Value.(*cacheEntry)
		c.order.Remove(tail)
		delete(c.items, entry.key)
		c.curBytes -= entry.size
	}
	return true
}

func (c *MediaLRUCache) Stats() CacheStats {
	c.mu.Lock()
	entries := int64(c.order.Len())
	bytes := c.curBytes
	c.mu.Unlock()
	return CacheStats{
		Entries: entries,
		Bytes:   bytes,
		Hits:    atomic.LoadInt64(&c.hits),
		Misses:  atomic.LoadInt64(&c.misses),
	}
}
