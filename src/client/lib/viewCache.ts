const MAX_VIEW_CACHE_ENTRIES = 100;
const viewCacheMap = new Map<string, unknown>();

function buildCacheKey(userId: string | undefined | null, key: string): string {
  return `${userId || 'anon'}::${key}`;
}

export function readViewCache<T>(userId: string | undefined | null, key: string): T | null {
  const fullKey = buildCacheKey(userId, key);
  if (!viewCacheMap.has(fullKey)) return null;
  const val = viewCacheMap.get(fullKey) as T;
  // 刷新 LRU 位置，保持热数据常驻
  viewCacheMap.delete(fullKey);
  viewCacheMap.set(fullKey, val);
  return val;
}

export function writeViewCache<T>(userId: string | undefined | null, key: string, data: T): void {
  const fullKey = buildCacheKey(userId, key);
  if (viewCacheMap.has(fullKey)) {
    viewCacheMap.delete(fullKey);
  } else if (viewCacheMap.size >= MAX_VIEW_CACHE_ENTRIES) {
    const oldestKey = viewCacheMap.keys().next().value;
    if (oldestKey !== undefined) {
      viewCacheMap.delete(oldestKey);
    }
  }
  viewCacheMap.set(fullKey, data);
}
