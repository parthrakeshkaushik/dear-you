/**
 * DEAR YOU — Secure Persistent Session Management (7–14 Days)
 *
 * Implements cryptographically signed, HttpOnly session expiry tracking
 * synchronized with Supabase Auth to guarantee genuine, server-enforced
 * persistent logins without storing sensitive tokens in localStorage.
 */

import { SignJWT, jwtVerify } from 'jose';
import type { NextResponse } from 'next/server';
import {
  SESSION_COOKIE_NAME,
  DURATION_COOKIE_NAME,
  DEFAULT_SESSION_DAYS,
  SUPPORTED_SESSION_DURATIONS,
  type SessionDurationDays,
} from './session-constants';

export {
  SESSION_COOKIE_NAME,
  DURATION_COOKIE_NAME,
  DEFAULT_SESSION_DAYS,
  SUPPORTED_SESSION_DURATIONS,
  type SessionDurationDays,
};

export const SESSION_JWT_ISSUER = 'urn:dearyou:auth';
export const SESSION_JWT_AUDIENCE = 'dear-you-platform';
export const SESSION_JWT_PURPOSE = 'creator_session';
const SESSION_KEY_DOMAIN = 'dear-you:domain:creator-session:v1';

const globalForDevSessionSecret = globalThis as typeof globalThis & {
  __dyDevSessionSecret?: Uint8Array;
  __dyDerivedSessionCache?: { raw: string; key: Uint8Array };
  __dyRevokedSessionJtis?: Map<string, number>;
  __dyUserRevokedAfter?: Map<string, number>;
};

async function deriveDomainSecretKey(rawSecret: string, domain: string): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(rawSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(domain));
  return new Uint8Array(sig);
}

function getRevokedJtiStore(): Map<string, number> {
  if (!globalForDevSessionSecret.__dyRevokedSessionJtis) {
    globalForDevSessionSecret.__dyRevokedSessionJtis = new Map<string, number>();
  }
  return globalForDevSessionSecret.__dyRevokedSessionJtis;
}

function getUserRevocationCutoffStore(): Map<string, number> {
  if (!globalForDevSessionSecret.__dyUserRevokedAfter) {
    globalForDevSessionSecret.__dyUserRevokedAfter = new Map<string, number>();
  }
  return globalForDevSessionSecret.__dyUserRevokedAfter;
}

/**
 * Revokes an individual session token ID (`jti`) until its natural expiration to block cookie replay.
 */
export function revokeSessionToken(jti?: string | null, expiresAtMs?: number): void {
  if (!jti) return;
  const store = getRevokedJtiStore();
  const now = Date.now();
  store.forEach((exp, id) => {
    if (exp <= now) store.delete(id);
  });
  store.set(jti, expiresAtMs && expiresAtMs > now ? expiresAtMs : now + 14 * 24 * 60 * 60 * 1000);
}

/**
 * Invalidates all existing persistent session tokens issued up to the current timestamp for a user.
 */
export function revokeAllUserSessions(userId?: string | null): void {
  if (!userId) return;
  getUserRevocationCutoffStore().set(userId, Date.now());
}

function isSessionRevoked(jti?: string, userId?: string, issuedAtMs?: number): boolean {
  const now = Date.now();
  if (jti) {
    const exp = getRevokedJtiStore().get(jti);
    if (exp && exp > now) {
      return true;
    }
  }
  if (userId) {
    const cutoff = getUserRevocationCutoffStore().get(userId);
    if (cutoff && (!issuedAtMs || issuedAtMs <= cutoff)) {
      return true;
    }
  }
  return false;
}

/**
 * Derives a cryptographic domain-separated server signing key for creator session tokens.
 * Prefers dedicated SESSION_SECRET and derives a domain-isolated 256-bit key so session tokens
 * can never collide with recipient JWT tokens. Never uses hardcoded fallback secrets.
 */
async function getSessionSigningSecret(): Promise<Uint8Array | null> {
  if (typeof window !== 'undefined') {
    throw new Error('persistent-session signing must only run in a server environment.');
  }

  const secret = (process.env.SESSION_SECRET || process.env.RECIPIENT_JWT_SECRET)?.trim();

  if (secret && secret.length >= 16) {
    if (globalForDevSessionSecret.__dyDerivedSessionCache?.raw === secret) {
      return globalForDevSessionSecret.__dyDerivedSessionCache.key;
    }
    const derived = await deriveDomainSecretKey(secret, SESSION_KEY_DOMAIN);
    globalForDevSessionSecret.__dyDerivedSessionCache = { raw: secret, key: derived };
    return derived;
  }

  // Only allow process-ephemeral random dev key outside production (never static literals)
  if (process.env.NODE_ENV !== 'production') {
    if (!globalForDevSessionSecret.__dyDevSessionSecret) {
      const randomBytes = new Uint8Array(32);
      crypto.getRandomValues(randomBytes);
      globalForDevSessionSecret.__dyDevSessionSecret = randomBytes;
    }
    return globalForDevSessionSecret.__dyDevSessionSecret;
  }

  return null;
}

/**
 * Creates a cryptographically signed session token enforcing exact expiry,
 * explicit HS256 algorithm, issuer, audience, JTI, and session purpose.
 */
export async function signSessionExpiryToken(
  userId: string,
  days: SessionDurationDays = DEFAULT_SESSION_DAYS,
  email?: string,
  role?: string
): Promise<{ token: string; expiresAt: number; maxAgeSeconds: number }> {
  const secret = await getSessionSigningSecret();
  if (!secret) {
    throw new Error('Server session signing secret is not configured.');
  }
  const safeDays: SessionDurationDays = days === 7 ? 7 : 14;
  const maxAgeSeconds = safeDays * 24 * 60 * 60;
  const issuedAtMs = Date.now();
  const expiresAt = issuedAtMs + maxAgeSeconds * 1000;
  const jti = crypto.randomUUID();

  const payload: Record<string, any> = {
    jti,
    userId,
    days: safeDays,
    expiresAt,
    issuedAt: issuedAtMs,
    purpose: SESSION_JWT_PURPOSE,
  };

  if (email && typeof email === 'string') {
    payload.email = email.trim().toLowerCase();
  }
  if (role && typeof role === 'string') {
    payload.role = role.trim().toLowerCase();
  }

  const token = await new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(SESSION_JWT_ISSUER)
    .setAudience(SESSION_JWT_AUDIENCE)
    .setSubject(userId)
    .setJti(jti)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt / 1000))
    .sign(secret);

  return { token, expiresAt, maxAgeSeconds };
}

/**
 * Verifies a signed session token using explicit HS256 algorithm allowlisting,
 * issuer/audience/purpose validation, expiration deadline, and JTI revocation status.
 */
export async function verifySessionExpiryToken(token?: string | null): Promise<{
  valid: boolean;
  jti?: string;
  userId?: string;
  email?: string;
  role?: string;
  days?: number;
  expiresAt?: number;
  expired?: boolean;
  revoked?: boolean;
}> {
  if (!token || typeof token !== 'string' || token.trim().length === 0) {
    return { valid: false };
  }

  try {
    const secret = await getSessionSigningSecret();
    if (!secret) {
      return { valid: false };
    }
    const { payload } = await jwtVerify(token.trim(), secret, {
      algorithms: ['HS256'],
      issuer: SESSION_JWT_ISSUER,
      audience: SESSION_JWT_AUDIENCE,
      requiredClaims: ['jti', 'iat', 'exp', 'purpose'],
      clockTolerance: 5,
    });

    if (payload.purpose !== SESSION_JWT_PURPOSE) {
      return { valid: false };
    }

    const jti = (payload.jti as string | undefined) || undefined;
    const issuedAtMs = Number(payload.issuedAt || (payload.iat ? Number(payload.iat) * 1000 : 0));
    const expiresAt = Number(payload.expiresAt || (payload.exp ? Number(payload.exp) * 1000 : 0));
    const userId = payload.userId as string;
    const email = payload.email as string | undefined;
    const role = payload.role as string | undefined;
    const days = Number(payload.days || DEFAULT_SESSION_DAYS);

    if (!userId || !jti || !expiresAt || Date.now() > expiresAt) {
      return { valid: false, expired: Date.now() > expiresAt, jti, userId, email, role, days, expiresAt };
    }

    if (isSessionRevoked(jti, userId, issuedAtMs)) {
      return { valid: false, revoked: true, jti, userId, email, role, days, expiresAt };
    }

    return { valid: true, jti, userId, email, role, days, expiresAt };
  } catch (err: any) {
    const isExpired = err?.code === 'ERR_JWT_EXPIRED' || err?.message?.includes('expired');
    return { valid: false, expired: isExpired };
  }
}

/**
 * Sets secure, HttpOnly persistent session cookies on a Next.js response.
 */
export function setSessionCookies(
  response: NextResponse,
  token: string,
  days: SessionDurationDays,
  maxAgeSeconds: number
) {
  const isProd = process.env.NODE_ENV === 'production';

  // 1. Session Expiry Token (HttpOnly, Secure, SameSite=Lax)
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: token,
    maxAge: maxAgeSeconds,
    path: '/',
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
  });

  // 2. Remember Duration Indicator (Readable by browser to configure Supabase client)
  response.cookies.set({
    name: DURATION_COOKIE_NAME,
    value: days.toString(),
    maxAge: maxAgeSeconds,
    path: '/',
    httpOnly: false,
    secure: isProd,
    sameSite: 'lax',
  });
}

/**
 * Clears all persistent session and Supabase auth cookies on logout or expiry.
 */
export function clearSessionCookies(response: NextResponse) {
  const isProd = process.env.NODE_ENV === 'production';

  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: '',
    maxAge: 0,
    path: '/',
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
  });

  response.cookies.set({
    name: DURATION_COOKIE_NAME,
    value: '',
    maxAge: 0,
    path: '/',
    httpOnly: false,
    secure: isProd,
    sameSite: 'lax',
  });
}
