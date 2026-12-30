// In-memory TTL cache for storefront metadata and catalog responses.

export interface StoreCacheEntry {
  data: unknown;
  expiresAt: number;
}

export const STORE_CACHE_TTL_MS = 60 * 1000;
export const storeCache = new Map<string, StoreCacheEntry>();

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of storeCache.entries()) {
    if (now > entry.expiresAt) {
      storeCache.delete(key);
    }
  }
}, 5 * 60 * 1000).unref?.();

export function invalidateStoreCache(storeId?: string) {
  if (!storeId) {
    storeCache.clear();
    return;
  }
  for (const key of Array.from(storeCache.keys())) {
    if (key.startsWith(`${storeId}:`)) {
      storeCache.delete(key);
    }
  }
}
