import { SignJWT, jwtVerify } from 'jose';

export const RECIPIENT_JWT_ISSUER = 'urn:dearyou:gift-access';
export const RECIPIENT_JWT_AUDIENCE = 'dear-you-recipient';
export const RECIPIENT_JWT_PURPOSE = 'recipient_gift_access';
const RECIPIENT_KEY_DOMAIN = 'dear-you:domain:recipient-gift:v1';

const globalForDevRecipientSecret = globalThis as typeof globalThis & {
  __dyDevRecipientSecret?: Uint8Array;
  __dyDerivedRecipientCache?: { raw: string; key: Uint8Array };
};

async function deriveRecipientDomainKey(rawSecret: string): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(rawSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(RECIPIENT_KEY_DOMAIN));
  return new Uint8Array(sig);
}

async function getRecipientJwtSecret(): Promise<Uint8Array | null> {
  if (typeof window !== 'undefined') {
    throw new Error('recipient-session signing must only run in a server environment.');
  }

  const secret = process.env.RECIPIENT_JWT_SECRET?.trim();

  if (secret && secret.length >= 16) {
    if (globalForDevRecipientSecret.__dyDerivedRecipientCache?.raw === secret) {
      return globalForDevRecipientSecret.__dyDerivedRecipientCache.key;
    }
    const derived = await deriveRecipientDomainKey(secret);
    globalForDevRecipientSecret.__dyDerivedRecipientCache = { raw: secret, key: derived };
    return derived;
  }

  if (process.env.NODE_ENV !== 'production') {
    if (!globalForDevRecipientSecret.__dyDevRecipientSecret) {
      const randomBytes = new Uint8Array(32);
      crypto.getRandomValues(randomBytes);
      globalForDevRecipientSecret.__dyDevRecipientSecret = randomBytes;
    }
    return globalForDevRecipientSecret.__dyDevRecipientSecret;
  }

  return null;
}

export const RECIPIENT_SESSION_DEFAULT_TTL_SECONDS = 60 * 60 * 24; // 24 hours
export const RECIPIENT_SESSION_MAX_LIFETIME_SECONDS = 60 * 60 * 24 * 7; // 7-day hard upper bound

export function getRecipientSessionTtlSeconds(): number {
  const raw = Number(process.env.RECIPIENT_SESSION_TTL_SECONDS);
  if (Number.isFinite(raw) && raw >= 300 && raw <= RECIPIENT_SESSION_MAX_LIFETIME_SECONDS) {
    return Math.floor(raw);
  }
  return RECIPIENT_SESSION_DEFAULT_TTL_SECONDS;
}

const COOKIE_NAME_PREFIX = 'dy_gift_session_';

export interface RecipientJWTPayload {
  giftId: string;
  slug: string;
  password_version: number;
  purpose: string;
  auth_time?: number;
  jti: string;
  iat: number;
  exp: number;
}

/**
 * Creates a cryptographically signed recipient access token bound to a specific
 * card ID, slug, password_version, issuer, audience, and explicit token purpose.
 */
export async function createRecipientToken(
  giftId: string,
  slug: string,
  passwordVersion: number = 1,
  authTimeSeconds?: number
): Promise<string> {
  const secret = await getRecipientJwtSecret();
  if (!secret) {
    throw new Error('Recipient JWT secret is not configured.');
  }
  const jti = crypto.randomUUID();
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlSec = getRecipientSessionTtlSeconds();
  const anchorAuthTime =
    typeof authTimeSeconds === 'number' && Number.isFinite(authTimeSeconds)
      ? Math.floor(authTimeSeconds)
      : nowSec;
  const hardCapExp = anchorAuthTime + RECIPIENT_SESSION_MAX_LIFETIME_SECONDS;
  const expSec = Math.min(nowSec + ttlSec, hardCapExp);

  return await new SignJWT({
    giftId,
    slug,
    password_version: Number(passwordVersion || 1),
    purpose: RECIPIENT_JWT_PURPOSE,
    auth_time: anchorAuthTime,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(RECIPIENT_JWT_ISSUER)
    .setAudience(RECIPIENT_JWT_AUDIENCE)
    .setJti(jti)
    .setIssuedAt(nowSec)
    .setExpirationTime(expSec)
    .sign(secret);
}

/**
 * Verifies the recipient access token using an explicit HS256 algorithm allowlist,
 * strict issuer/audience/purpose validation, and password_version revocation checks.
 */
export async function verifyRecipientToken(
  token: string,
  expectedGiftId: string,
  expectedPasswordVersion: number = 1,
  expectedSlug?: string
): Promise<{
  valid: boolean;
  passwordRevoked?: boolean;
  shouldRefresh?: boolean;
  authTime?: number;
}> {
  if (!token || typeof token !== 'string' || token.trim().length === 0) {
    return { valid: false };
  }
  try {
    const secret = await getRecipientJwtSecret();
    if (!secret) {
      return { valid: false };
    }
    const { payload } = await jwtVerify(token.trim(), secret, {
      algorithms: ['HS256'],
      issuer: RECIPIENT_JWT_ISSUER,
      audience: RECIPIENT_JWT_AUDIENCE,
      requiredClaims: ['jti', 'iat', 'exp', 'purpose'],
      clockTolerance: 5,
    });

    if (payload.purpose !== RECIPIENT_JWT_PURPOSE) {
      return { valid: false };
    }
    if (payload.giftId !== expectedGiftId) {
      return { valid: false };
    }
    if (expectedSlug && payload.slug !== expectedSlug) {
      return { valid: false };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const authTime =
      typeof (payload as any).auth_time === 'number'
        ? (payload as any).auth_time
        : Number(payload.iat || nowSec);
    if (nowSec > authTime + RECIPIENT_SESSION_MAX_LIFETIME_SECONDS) {
      return { valid: false };
    }

    const tokenVersion = Number((payload as any).password_version || 1);
    const currentVersion = Number(expectedPasswordVersion || 1);

    if (tokenVersion !== currentVersion) {
      return { valid: false, passwordRevoked: true };
    }

    const ttlSec = getRecipientSessionTtlSeconds();
    const expSec = Number(payload.exp || 0);
    const remainingSec = expSec - nowSec;
    const hardCapRemaining = authTime + RECIPIENT_SESSION_MAX_LIFETIME_SECONDS - nowSec;
    const shouldRefresh =
      remainingSec < Math.floor(ttlSec / 2) &&
      hardCapRemaining > 60 &&
      remainingSec < hardCapRemaining - 30;

    return { valid: true, shouldRefresh, authTime };
  } catch {
    return { valid: false };
  }
}

export function getRecipientCookieName(slug: string): string {
  return `${COOKIE_NAME_PREFIX}${slug}`;
}
