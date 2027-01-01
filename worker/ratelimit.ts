/**
 * Lightweight isolate-scoped sliding-window rate limiter for Cloudflare Workers.
 * Uses bounded in-memory maps with lazy expiration cleanup so memory stays flat.
 */

interface Bucket {
  count: number;
  resetAt: number;
}

const MAX_KEYS = 5000;
const buckets = new Map<string, Bucket>();
let lastSweepAt = 0;

function sweepExpired(now: number): void {
  if (now - lastSweepAt < 30_000 && buckets.size < MAX_KEYS) return;
  lastSweepAt = now;
  for (const [k, v] of buckets) {
    if (v.resetAt <= now) {
      buckets.delete(k);
    }
  }
  // If still over cap under heavy spray, drop oldest entries
  if (buckets.size >= MAX_KEYS) {
    const excess = buckets.size - Math.floor(MAX_KEYS * 0.75);
    let dropped = 0;
    for (const k of buckets.keys()) {
      buckets.delete(k);
      dropped++;
      if (dropped >= excess) break;
    }
  }
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export function checkRateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  sweepExpired(now);

  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return {
      allowed: true,
      remaining: Math.max(0, limit - 1),
      retryAfterSec: Math.ceil(windowMs / 1000),
    };
  }

  if (existing.count >= limit) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  existing.count += 1;
  return {
    allowed: true,
    remaining: Math.max(0, limit - existing.count),
    retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
  };
}

export function getClientIp(headers: { get: (name: string) => string | undefined | null }): string {
  const cfIp = (headers.get('cf-connecting-ip') || '').trim();
  if (cfIp) return cfIp.slice(0, 64);
  const forwarded = (headers.get('x-forwarded-for') || '').split(',')[0]?.trim() || '';
  if (forwarded) return forwarded.slice(0, 64);
  const realIp = (headers.get('x-real-ip') || '').trim();
  if (realIp) return realIp.slice(0, 64);
  return 'unknown';
}
