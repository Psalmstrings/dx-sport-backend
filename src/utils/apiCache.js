/**
 * Lightweight in-memory TTL cache for high-frequency public sports endpoints.
 * Automatically expires entries and supports prefix-based invalidation on writes.
 */
class ApiCache {
  constructor() {
    this.store = new Map();
    this.inflight = new Map();
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  set(key, value, ttlMs = 10000) {
    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlMs
    });
  }

  /**
   * Retrieve cached value or run loaderFn once (coalescing concurrent cold misses).
   */
  async getOrSet(key, ttlMs, loaderFn) {
    const cached = this.get(key);
    if (cached !== null) {
      return cached;
    }

    if (this.inflight.has(key)) {
      return this.inflight.get(key);
    }

    const promise = Promise.resolve()
      .then(() => loaderFn())
      .then((value) => {
        if (value !== null && value !== undefined) {
          this.set(key, value, ttlMs);
        }
        return value;
      })
      .finally(() => {
        this.inflight.delete(key);
      });

    this.inflight.set(key, promise);
    return promise;
  }

  invalidatePrefix(prefix) {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
    for (const key of this.inflight.keys()) {
      if (key.startsWith(prefix)) {
        this.inflight.delete(key);
      }
    }
  }

  clear() {
    this.store.clear();
    this.inflight.clear();
  }
}

module.exports = new ApiCache();
