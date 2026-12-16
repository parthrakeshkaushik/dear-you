import fs from 'node:fs';
import { createAdminClient } from '@/lib/supabase/admin';
import { findGiftBySlugOrId } from '@/lib/gifts/access-control';
import { isSafeCustomPhotoPath } from '@/lib/security/path-and-url';
import { detectImageMagicBytes } from '@/lib/security/file-security.mjs';
import { resolveIsolatedStorageFilePath } from '@/lib/security/isolated-storage.mjs';
import type { Gift } from '@/types/gift';

export function isSupabaseStorageConfigured(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  return Boolean(url && key && !url.includes('placeholder') && !key.includes('placeholder'));
}

/**
 * Extracts a validated `gift-photos/<folderId>/<filename>` path from either
 * a raw storage path, `/api/gifts/photo/preview?path=...`, or `/api/gifts/<id_or_slug>/photo?path=...`.
 */
export function extractPhotoStoragePath(assetRef?: string | null): string | null {
  if (!assetRef || typeof assetRef !== 'string') return null;
  const trimmed = assetRef.trim();

  if (trimmed.startsWith('gift-photos/')) {
    return isSafeCustomPhotoPath(trimmed) ? trimmed : null;
  }

  if (
    trimmed.startsWith('/api/gifts/photo/preview?') ||
    /^\/api\/gifts\/[a-zA-Z0-9_-]+\/photo\?/.test(trimmed)
  ) {
    try {
      const parsed = new URL(trimmed, 'http://localhost');
      const p = parsed.searchParams.get('path');
      return p && isSafeCustomPhotoPath(p) ? p : null;
    } catch {
      return null;
    }
  }

  return null;
}

export function buildCanonicalGiftPhotoUrl(
  giftIdOrSlug: string,
  storagePath: string
): string {
  return `/api/gifts/${encodeURIComponent(giftIdOrSlug)}/photo?path=${encodeURIComponent(storagePath)}`;
}

export type PhotoPathOwnershipResult =
  | { ok: true }
  | { ok: false; status: 400 | 403; error: string };

/**
 * Enforces creator ownership on any `gift-photos/<folderId>/<filename>` reference
 * attached to a gift save/publish payload or preview request.
 */
export async function verifyPhotoStoragePathOwnership(
  storagePath: string,
  userId: string,
  isDeveloper: boolean,
  expectedGiftId?: string
): Promise<PhotoPathOwnershipResult> {
  if (!isSafeCustomPhotoPath(storagePath)) {
    return { ok: false, status: 400, error: 'Invalid gift photo storage path.' };
  }

  if (isDeveloper) {
    return { ok: true };
  }

  const segments = storagePath.split('/');
  const folderId = segments[1] || '';

  if (folderId.startsWith('gift-draft-')) {
    if (!folderId.startsWith(`gift-draft-${userId}-`) && folderId !== `gift-draft-${userId}`) {
      return {
        ok: false,
        status: 403,
        error: 'Forbidden: You do not own this draft photograph.',
      };
    }
    return { ok: true };
  }

  const gift = await findGiftBySlugOrId(folderId);
  if (!gift || gift.owner_id !== userId) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: You do not own this gift photograph.',
    };
  }

  if (expectedGiftId && gift.id !== expectedGiftId) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Photo path belongs to a different gift.',
    };
  }

  return { ok: true };
}

/**
 * Confirms that a requested storage path is legitimately attached to this specific gift record
 * (preventing cross-gift photo enumeration/IDOR).
 */
export function verifyPhotoReferencedByGift(
  gift: Gift,
  storagePath: string
): boolean {
  if (!isSafeCustomPhotoPath(storagePath)) return false;

  const candidates: Array<string | undefined | null> = [
    gift.cover_image,
    ...(gift.memories || []).flatMap((m: any) => [m?.image_path, m?.image_url]),
    ...(gift.timeline_entries || []).map((t: any) => t?.image_path),
    ...((gift.theme_config as any)?.memories || []).flatMap((m: any) => [m?.image_path, m?.image_url]),
    ...((gift.theme_config as any)?.timeline_entries || []).map((t: any) => t?.image_path),
  ];

  for (const candidate of candidates) {
    const extracted = extractPhotoStoragePath(candidate);
    if (extracted && extracted === storagePath) {
      return true;
    }
  }

  return false;
}

export async function loadPrivatePhotoBuffer(storagePath: string): Promise<{
  buffer: Buffer;
  mimeType: string;
  ext: string;
} | null> {
  if (!isSafeCustomPhotoPath(storagePath)) return null;

  let rawBuffer: Buffer | null = null;

  // 1. Fetch from private Supabase Storage bucket (`gifts`)
  try {
    const supabaseAdmin = createAdminClient();
    const { data, error } = await supabaseAdmin.storage
      .from('gifts')
      .download(storagePath);

    if (data && !error) {
      rawBuffer = Buffer.from(await data.arrayBuffer());
    }
  } catch (err) {
    console.warn('Supabase private photo download note:', err);
  }

  // 2. Isolated non-executable local fallback (strictly outside public/)
  if (!rawBuffer) {
    const isolatedPath = resolveIsolatedStorageFilePath(storagePath);
    if (isolatedPath && fs.existsSync(isolatedPath)) {
      rawBuffer = fs.readFileSync(isolatedPath);
    }
  }

  if (!rawBuffer) return null;

  const magic = detectImageMagicBytes(rawBuffer);
  if (!magic.valid || !magic.mimeType || !magic.format) {
    return null;
  }

  return {
    buffer: rawBuffer,
    mimeType: magic.mimeType,
    ext: magic.format,
  };
}
