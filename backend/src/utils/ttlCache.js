// A small in-memory cache with an expiry time (TTL) and a size limit.
//
//   const cache = createCache({ name, description, ttlMs, maxEntries })
//   const { value, cached } = await cache.wrap(key, () => expensiveCall())
//
// - Values expire after ttlMs, so data can't stay stale for long.
// - When full, the oldest entry is dropped (Map keeps insertion order).
// - wrap() shares one in-flight call between identical concurrent requests.
// - Hits and misses are counted for the AI Monitoring page.
// The cache lives in one server process: several instances each have their
// own (use Redis when that matters).

const caches = new Map();

export const createCache = ({ name, description, ttlMs, maxEntries = 500 }) => {
  const entries = new Map(); // key -> { value, expiresAt }
  const inFlight = new Map(); // key -> Promise
  const stats = { hits: 0, misses: 0 };

  const get = (key) => {
    const entry = entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt < Date.now()) {
      entries.delete(key);
      return undefined;
    }
    return entry.value;
  };

  const set = (key, value) => {
    entries.delete(key);
    entries.set(key, { value, expiresAt: Date.now() + ttlMs });
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
  };

  // shouldCache(value) can refuse to store a value (e.g. a degraded result).
  const wrap = async (key, load, { shouldCache = () => true } = {}) => {
    const cached = get(key);
    if (cached !== undefined) {
      stats.hits++;
      return { value: cached, cached: true };
    }
    if (inFlight.has(key)) {
      stats.hits++;
      return { value: await inFlight.get(key), cached: true };
    }
    stats.misses++;
    const promise = load();
    inFlight.set(key, promise);
    try {
      const value = await promise;
      if (shouldCache(value)) set(key, value);
      return { value, cached: false };
    } finally {
      inFlight.delete(key);
    }
  };

  const cache = {
    name,
    description,
    wrap,
    clear: () => entries.clear(),
    stats: () => ({ name, description, size: entries.size, ttlSeconds: ttlMs / 1000, ...stats }),
  };
  caches.set(name, cache);
  return cache;
};

export const cacheStats = () => [...caches.values()].map((c) => c.stats());
