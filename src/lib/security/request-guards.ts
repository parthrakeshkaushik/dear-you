import { NextRequest, NextResponse } from 'next/server';
import { stripPrototypeKeys } from './file-security.mjs';

export { stripPrototypeKeys };

export const DEFAULT_MAX_JSON_BYTES = 512 * 1024; // 512 KB default API JSON cap
export const MAX_GIFT_SAVE_JSON_BYTES = 16 * 1024 * 1024; // 16 MB for gift saves carrying embedded images

const globalConcurrency = globalThis as typeof globalThis & {
  __dyConcurrencySlots?: Map<string, number>;
};

function getConcurrencyMap(): Map<string, number> {
  if (!globalConcurrency.__dyConcurrencySlots) {
    globalConcurrency.__dyConcurrencySlots = new Map<string, number>();
  }
  return globalConcurrency.__dyConcurrencySlots;
}

/**
 * Safely parses a JSON request body while strictly bounding both declared `Content-Length`
 * and actual UTF-8 payload byte size (preventing chunked-transfer OOM payloads).
 */
export async function readBoundedJsonBody<T = Record<string, any>>(
  request: NextRequest | Request,
  maxBytes: number = DEFAULT_MAX_JSON_BYTES
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  const declaredLen = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: `Request payload too large (limit ${Math.round(maxBytes / 1024)} KB).` },
        { status: 413 }
      ),
    };
  }

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Unable to read request body.' }, { status: 400 }),
    };
  }

  if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: `Request payload exceeds maximum size (${Math.round(maxBytes / 1024)} KB).` },
        { status: 413 }
      ),
    };
  }

  if (!rawText.trim()) {
    return { ok: true, data: {} as T };
  }

  try {
    const parsed = JSON.parse(rawText);
    return { ok: true, data: stripPrototypeKeys(parsed) as T };
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Malformed JSON request body.' }, { status: 400 }),
    };
  }
}

/**
 * Enforces an in-process concurrency cap for CPU/memory-heavy handlers (ZIP export, audio upload)
 * to protect the runtime against request-flood resource exhaustion.
 */
export async function withConcurrencySlot<T>(
  bucket: string,
  maxConcurrent: number,
  fn: () => Promise<T>
): Promise<{ ok: true; result: T } | { ok: false; response: NextResponse }> {
  const map = getConcurrencyMap();
  const active = map.get(bucket) || 0;
  if (active >= maxConcurrent) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Server is currently busy processing similar requests. Please retry shortly.' },
        { status: 503, headers: { 'Retry-After': '5' } }
      ),
    };
  }

  map.set(bucket, active + 1);
  try {
    const result = await fn();
    return { ok: true, result };
  } finally {
    const remaining = Math.max(0, (map.get(bucket) || 1) - 1);
    if (remaining === 0) map.delete(bucket);
    else map.set(bucket, remaining);
  }
}
