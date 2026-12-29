/**
 * File: lib/security/rate-limit.ts
 * Purpose: Sliding-window in-memory rate limiter for API request protection.
 * Connections:
 *   - Used by `controllers/ai.controller.ts` to throttle per-user AI diagram generation.
 * Functions:
 *   - checkRateLimit: Records a request timestamp and returns allow/deny + retry-after seconds.
 */

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

const globalRateStore = globalThis as typeof globalThis & {
  __aiRateLimitBuckets?: Map<string, number[]>;
};

function getBuckets(): Map<string, number[]> {
  if (!globalRateStore.__aiRateLimitBuckets) {
    globalRateStore.__aiRateLimitBuckets = new Map<string, number[]>();
  }
  return globalRateStore.__aiRateLimitBuckets;
}

// Enforce a per-key sliding window rate limit in memory; suitable for single-instance/serverless burst control.
export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): RateLimitResult {
  const buckets = getBuckets();
  const now = Date.now();
  const windowStart = now - windowMs;

  if (buckets.size > 5000) {
    for (const [bucketKey, timestamps] of buckets.entries()) {
      if (!timestamps.length || timestamps[timestamps.length - 1] <= windowStart) {
        buckets.delete(bucketKey);
      }
    }
  }

  const recent = (buckets.get(key) ?? []).filter((ts) => ts > windowStart);
  if (recent.length >= maxRequests) {
    const oldest = recent[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    buckets.set(key, recent);
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  recent.push(now);
  buckets.set(key, recent);
  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - recent.length),
    retryAfterSeconds: 0,
  };
}
