/**
 * Distributed & In-Memory Sliding-Window Rate Limiter with Trusted Proxy Resolution
 *
 * - Supports Upstash Redis REST (`UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`)
 *   or Supabase PostgreSQL RPC (`consume_distributed_rate_limit`) for multi-instance coordination,
 *   backed by a memory-bounded local sliding window.
 * - Resolves client IPs from trusted reverse-proxy headers (`TRUSTED_PROXY_HOPS`) rather than
 *   trusting attacker-spoofed leftmost `X-Forwarded-For` values.
 */

import { isIP } from 'node:net';

interface RateLimitRecord {
  attempts: number;
  resetAt: number;
}

const MAX_MEMORY_ENTRIES = 10_000;
const memoryStore = new Map<string, RateLimitRecord>();

export const DEFAULT_MAX_ATTEMPTS = 10;
export const DEFAULT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes window

function pruneMemoryStore(now: number): void {
  if (memoryStore.size <= MAX_MEMORY_ENTRIES) return;
  memoryStore.forEach((v, k) => {
    if (now > v.resetAt) {
      memoryStore.delete(k);
    }
  });
  if (memoryStore.size > MAX_MEMORY_ENTRIES) {
    const keys = Array.from(memoryStore.keys());
    const excess = memoryStore.size - MAX_MEMORY_ENTRIES;
    for (let i = 0; i < excess; i++) {
      memoryStore.delete(keys[i]);
    }
  }
}

function normalizeCandidateIp(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^\[|\]$/g, '');
  if (!cleaned || cleaned.length > 64) return null;
  return isIP(cleaned) !== 0 ? cleaned : null;
}

/**
 * Extracts validated client IP using trusted proxy configuration (`TRUSTED_PROXY_HOPS`).
 * Prefers edge-set platform headers (`x-vercel-forwarded-for`, `cf-connecting-ip`),
 * and selects the right-most untrusted hop from `x-forwarded-for` so clients cannot
 * spoof arbitrary leftmost IPs to bypass rate limiting.
 */
export function getClientIp(request: Request): string {
  const cfIp = normalizeCandidateIp(request.headers.get('cf-connecting-ip'));
  if (cfIp) return cfIp;

  const vercelFwd = request.headers.get('x-vercel-forwarded-for');
  if (vercelFwd) {
    const firstValid = vercelFwd
      .split(',')
      .map((part) => normalizeCandidateIp(part))
      .find(Boolean);
    if (firstValid) return firstValid;
  }

  const realIp = normalizeCandidateIp(request.headers.get('x-real-ip'));
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const validHops = forwarded
      .split(',')
      .map((part) => normalizeCandidateIp(part))
      .filter((ip): ip is string => Boolean(ip));

    if (validHops.length > 0) {
      const configuredHops = Number(process.env.TRUSTED_PROXY_HOPS || 1);
      const trustedHops = Number.isFinite(configuredHops) && configuredHops >= 1 ? Math.floor(configuredHops) : 1;
      const clientIndex = Math.max(0, validHops.length - trustedHops);
      return validHops[clientIndex];
    }
  }

  if (realIp) return realIp;
  return '127.0.0.1';
}

export function checkRateLimit(
  key: string,
  maxAttempts: number = DEFAULT_MAX_ATTEMPTS,
  windowMs: number = DEFAULT_WINDOW_MS
): { allowed: boolean; remainingAttempts: number; retryAfterSeconds?: number } {
  const now = Date.now();
  const record = memoryStore.get(key);

  if (!record || now > record.resetAt) {
    return { allowed: true, remainingAttempts: maxAttempts };
  }

  if (record.attempts >= maxAttempts) {
    const retryAfterSeconds = Math.ceil((record.resetAt - now) / 1000);
    return { allowed: false, remainingAttempts: 0, retryAfterSeconds };
  }

  return { allowed: true, remainingAttempts: maxAttempts - record.attempts };
}

export function recordFailedAttempt(
  key: string,
  maxAttempts: number = DEFAULT_MAX_ATTEMPTS,
  windowMs: number = DEFAULT_WINDOW_MS
): { remainingAttempts: number; isBlocked: boolean; retryAfterSeconds?: number } {
  const now = Date.now();
  pruneMemoryStore(now);
  const record = memoryStore.get(key);

  if (!record || now > record.resetAt) {
    memoryStore.set(key, { attempts: 1, resetAt: now + windowMs });
    return { remainingAttempts: Math.max(0, maxAttempts - 1), isBlocked: maxAttempts <= 1 };
  }

  record.attempts += 1;
  if (record.attempts >= maxAttempts) {
    const retryAfterSeconds = Math.ceil((record.resetAt - now) / 1000);
    return { remainingAttempts: 0, isBlocked: true, retryAfterSeconds };
  }

  return { remainingAttempts: maxAttempts - record.attempts, isBlocked: false };
}

/**
 * Atomically checks and increments a sliding-window rate limit counter in memory.
 */
export function consumeRateLimit(
  key: string,
  maxAttempts: number = DEFAULT_MAX_ATTEMPTS,
  windowMs: number = DEFAULT_WINDOW_MS
): { allowed: boolean; remainingAttempts: number; retryAfterSeconds?: number } {
  const status = checkRateLimit(key, maxAttempts, windowMs);
  if (!status.allowed) {
    return status;
  }
  const updated = recordFailedAttempt(key, maxAttempts, windowMs);
  return {
    allowed: true,
    remainingAttempts: updated.remainingAttempts,
  };
}

/**
 * Distributed rate-limit check + increment across Upstash Redis REST or Supabase DB RPC,
 * transparently synchronizing with local in-memory protection.
 */
export async function consumeDistributedRateLimit(
  key: string,
  maxAttempts: number = DEFAULT_MAX_ATTEMPTS,
  windowMs: number = DEFAULT_WINDOW_MS
): Promise<{ allowed: boolean; remainingAttempts: number; retryAfterSeconds?: number; backend: 'redis' | 'supabase' | 'memory' }> {
  // Fast local short-circuit if already blocked locally
  const localCheck = checkRateLimit(key, maxAttempts, windowMs);
  if (!localCheck.allowed) {
    return { ...localCheck, backend: 'memory' };
  }

  // 1. Optional Upstash Redis REST pipeline (`INCR` + `PEXPIRE`)
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (redisUrl && redisToken) {
    try {
      const encodedKey = encodeURIComponent(`dy:rl:${key}`);
      const res = await fetch(`${redisUrl.replace(/\/+$/, '')}/incr/${encodedKey}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${redisToken}` },
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        const json = await res.json();
        const count = Number(json?.result || 1);
        if (count === 1) {
          await fetch(`${redisUrl.replace(/\/+$/, '')}/pexpire/${encodedKey}/${windowMs}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${redisToken}` },
            signal: AbortSignal.timeout(1000),
          }).catch(() => {});
        }
        if (count > maxAttempts) {
          const retryAfterSeconds = Math.ceil(windowMs / 1000);
          return { allowed: false, remainingAttempts: 0, retryAfterSeconds, backend: 'redis' };
        }
        return { allowed: true, remainingAttempts: Math.max(0, maxAttempts - count), backend: 'redis' };
      }
    } catch {
      // Fall through cleanly
    }
  }

  // 2. Supabase distributed RPC (`consume_distributed_rate_limit`) when database is reachable
  if (process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.NEXT_PUBLIC_SUPABASE_URL) {
    try {
      const { createAdminClient } = await import('../supabase/admin');
      const supabaseAdmin = createAdminClient();
      const { data, error } = await supabaseAdmin.rpc('consume_distributed_rate_limit', {
        p_key: key,
        p_max_attempts: maxAttempts,
        p_window_ms: windowMs,
      });
      if (!error && data) {
        const row = Array.isArray(data) ? data[0] : data;
        if (row && typeof row.allowed === 'boolean') {
          if (!row.allowed) {
            return {
              allowed: false,
              remainingAttempts: 0,
              retryAfterSeconds: Number(row.retry_after_seconds || Math.ceil(windowMs / 1000)),
              backend: 'supabase',
            };
          }
          return {
            allowed: true,
            remainingAttempts: Number(row.remaining_attempts ?? 0),
            backend: 'supabase',
          };
        }
      }
    } catch {
      // Fallback to bounded local window if RPC migration is pending
    }
  }

  // 3. Fallback bounded local window
  return { ...consumeRateLimit(key, maxAttempts, windowMs), backend: 'memory' };
}

export function resetRateLimit(key: string): void {
  memoryStore.delete(key);
}
