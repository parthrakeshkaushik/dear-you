/**
 * DEAR YOU — OTP Generator & Safe Database Persistence Utilities
 */

import crypto from 'node:crypto';
import { SupabaseClient } from '@supabase/supabase-js';

export const OTP_TTL_MS = 5 * 60 * 1000; // 5-minute short OTP lifetime
export const OTP_MAX_VERIFY_ATTEMPTS = 5;

const globalForOtpReplay = globalThis as typeof globalThis & {
  __dyUsedOtpNonces?: Map<string, number>;
};

function getUsedOtpNonces(): Map<string, number> {
  if (!globalForOtpReplay.__dyUsedOtpNonces) {
    globalForOtpReplay.__dyUsedOtpNonces = new Map<string, number>();
  }
  return globalForOtpReplay.__dyUsedOtpNonces;
}

/**
 * Generates a cryptographically strong, 6-digit numeric OTP code.
 */
export function generateOtp(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

/**
 * Generates a salted SHA-256 hash of a numeric OTP so plaintext OTPs never rest inside database metadata.
 */
export function hashOtpCode(otpCode: string, salt?: string): { hash: string; salt: string } {
  const actualSalt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto
    .createHmac('sha256', actualSalt)
    .update(String(otpCode).trim())
    .digest('hex');
  return { hash, salt: actualSalt };
}

/**
 * Verifies whether an entered OTP matches either a salted SHA-256 OTP hash or (for backward compat)
 * an expected plaintext value using constant-time equality.
 */
export function isOtpCodeValid(
  token: string,
  expectedOtp?: string | null,
  otpHash?: string | null,
  otpSalt?: string | null
): boolean {
  const clean = token.trim();
  if (!clean) return false;

  if (otpHash && otpSalt) {
    const computed = hashOtpCode(clean, otpSalt).hash;
    const a = Buffer.from(computed, 'hex');
    const b = Buffer.from(String(otpHash).trim(), 'hex');
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  if (!expectedOtp || typeof expectedOtp !== 'string') return false;
  const cleanExpected = expectedOtp.trim();
  if (!cleanExpected) return false;
  const a = Buffer.from(clean, 'utf8');
  const b = Buffer.from(cleanExpected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Marks a single-use OTP nonce/digest as consumed to prevent concurrent replay races.
 * Returns true if first use, false if already consumed within its TTL window.
 */
export function consumeOtpNonce(nonceKey: string, ttlMs: number = OTP_TTL_MS): boolean {
  if (!nonceKey) return false;
  const store = getUsedOtpNonces();
  const now = Date.now();
  store.forEach((exp, key) => {
    if (exp <= now) store.delete(key);
  });
  const existingExp = store.get(nonceKey);
  if (existingExp && existingExp > now) {
    return false;
  }
  store.set(nonceKey, now + ttlMs);
  return true;
}

/**
 * Safely upserts a user into public.admin_users.
 * If optional columns (country_code, phone, phone_verified, etc.) are not yet
 * migrated in the remote database schema, it falls back to the core columns so
 * the operation never errors or blocks registration/login.
 */
export async function safeUpsertAdminUser(
  supabaseAdmin: SupabaseClient,
  payload: {
    id: string;
    email: string;
    display_name: string;
    role?: string;
    account_status?: string;
    last_active_at?: string;
    registration_method?: 'email' | 'mobile';
    phone?: string;
    phone_verified?: boolean;
    email_verified?: boolean;
    country_code?: string;
  }
): Promise<{ success: boolean; error?: string }> {
  try {
    // Attempt full upsert first
    const { error } = await supabaseAdmin.from('admin_users').upsert(payload);
    if (!error) {
      return { success: true };
    }

    // If schema cache says columns are missing, fallback to verified core columns
    const corePayload = {
      id: payload.id,
      email: payload.email,
      display_name: payload.display_name,
      role: payload.role || 'creator',
      account_status: payload.account_status || 'active',
      last_active_at: payload.last_active_at || new Date().toISOString(),
    };

    const { error: coreErr } = await supabaseAdmin.from('admin_users').upsert(corePayload);
    if (coreErr) {
      console.warn('Fallback core upsert error on admin_users:', coreErr.message);
      return { success: false, error: coreErr.message };
    }

    return { success: true };
  } catch (err: any) {
    console.warn('Exception during admin_users upsert:', err?.message);
    return { success: false, error: err?.message };
  }
}

/**
 * Safely records an entry into public.otp_verification_logs.
 * Gracefully ignores if table is not yet present in schema cache.
 */
export async function safeLogOtp(
  supabaseAdmin: SupabaseClient,
  entry: {
    destination: string;
    destination_type: 'email' | 'mobile';
    action_type: 'signup' | 'login' | 'recovery';
    attempts_count?: number;
    verified?: boolean;
    ip_address?: string;
    expires_at: string;
    verified_at?: string;
  }
) {
  try {
    await supabaseAdmin.from('otp_verification_logs').insert({
      destination: entry.destination,
      destination_type: entry.destination_type,
      action_type: entry.action_type,
      attempts_count: entry.attempts_count || 1,
      verified: entry.verified || false,
      ip_address: entry.ip_address || '127.0.0.1',
      expires_at: entry.expires_at,
      verified_at: entry.verified_at,
    });
  } catch (err: any) {
    // Table not migrated yet; safely ignore
  }
}
