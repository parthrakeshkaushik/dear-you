import { z } from 'zod';
import { isValidUuid } from './uuid.mjs';

/**
 * Escapes PostgreSQL LIKE/ILIKE wildcard characters (`\`, `%`, `_`) so user input
 * is matched literally and cannot cause wildcard amplification or substring matching bugs.
 */
export function escapeLikePattern(input: string): string {
  return String(input || '').replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Validates URL/gift slugs strictly as lowercase alphanumeric + hyphen identifiers,
 * rejecting PostgREST filter syntax characters (`,().*`), null bytes, or whitespace.
 */
export function validateSlugParam(rawSlug: unknown): { valid: boolean; normalized: string; error?: string } {
  if (typeof rawSlug !== 'string') {
    return { valid: false, normalized: '', error: 'Slug must be a string.' };
  }
  const normalized = rawSlug.trim().toLowerCase();
  if (normalized.length < 2 || normalized.length > 100) {
    return { valid: false, normalized, error: 'Slug length must be between 2 and 100 characters.' };
  }
  if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Slug contains invalid characters. Use lowercase letters, numbers, and hyphens only.',
    };
  }
  return { valid: true, normalized };
}

export function validateUuidParam(rawId: unknown): boolean {
  return typeof rawId === 'string' && isValidUuid(rawId.trim());
}

export const giftsQuerySchema = z
  .object({
    id: z.string().trim().optional(),
    slug: z.string().trim().optional(),
  })
  .strict();

export const resetPasswordSchema = z.object({
  method: z.enum(['email', 'mobile']).optional(),
  identifier: z.string().trim().min(3).max(254),
  country_code: z.string().trim().max(10).optional(),
  captcha_token: z.string().trim().max(4096).optional(),
});

export const verifyGiftPasswordSchema = z.object({
  password: z.string().min(1).max(256),
});
