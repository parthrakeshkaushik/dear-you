import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveAuthenticatedUserFromRequest, AuthenticatedRequestUser } from '@/lib/auth/roles';
import { isValidUuid, isSafeCustomStoragePath } from '@/lib/security/path-and-url';
import { MOCK_GIFTS } from '@/lib/mock-data';
import { Gift, MusicSource } from '@/types/gift';

/**
 * Unpacks and parses raw database rows into fully typed Gift objects.
 */
export function unpackDatabaseGift(row: any): Gift {
  if (!row) return row;
  const themeConfig =
    row.theme_config && typeof row.theme_config === 'object' ? row.theme_config : {};
  const musicConfig =
    themeConfig.music && typeof themeConfig.music === 'object' ? themeConfig.music : {};

  return {
    ...row,
    music_enabled:
      typeof musicConfig.enabled === 'boolean' ? musicConfig.enabled : Boolean(row.music_url),
    music_source: (musicConfig.source as MusicSource) || (row.music_url ? 'library' : 'none'),
    library_track_id: musicConfig.library_track_id,
    custom_audio_storage_path: musicConfig.custom_audio_storage_path,
    custom_audio_filename: musicConfig.custom_audio_filename,
    audio_duration: musicConfig.duration,
    playback_start_time: musicConfig.start_time ?? 0,
    playback_end_time: musicConfig.end_time,
    loop_enabled: musicConfig.loop ?? true,
    music_url: row.music_url || musicConfig.url,
    music_title: row.music_title || musicConfig.title,
    sections: themeConfig.sections || row.sections || [],
    memories: themeConfig.memories || row.memories || [],
    timeline_entries: themeConfig.timeline_entries || row.timeline_entries || [],
    quiz_questions: themeConfig.quiz_questions || row.quiz_questions || [],
    secret_messages: themeConfig.secret_messages || row.secret_messages || [],
    letters: themeConfig.letters || row.letters || [],
    wishes: themeConfig.wishes || row.wishes || [],
    // Reconcile top-level password_version column and theme_config.password_version monotonically
    // so separate endpoints never issue and verify tokens against divergent version numbers.
    password_version:
      row.password_version != null && themeConfig.password_version != null
        ? Math.max(Number(row.password_version), Number(themeConfig.password_version), 1)
        : row.password_version ?? themeConfig.password_version ?? 1,
    password_page_config: row.password_page_config || themeConfig.password_page,
    expiry_page_config: row.expiry_page_config || themeConfig.expiry_page,
  };
}

/**
 * Resolves a gift by either UUID `id` or `slug` from in-memory store or Supabase.
 */
export async function findGiftBySlugOrId(identifier: string): Promise<Gift | null> {
  if (!identifier) return null;

  const memMatch =
    MOCK_GIFTS[identifier] ||
    Object.values(MOCK_GIFTS).find((g) => g.id === identifier || g.slug === identifier);
  if (memMatch) {
    return memMatch;
  }

  try {
    const supabaseAdmin = createAdminClient();
    const query = supabaseAdmin.from('gifts').select('*');
    const { data } = await (isValidUuid(identifier)
      ? query.eq('id', identifier)
      : query.eq('slug', identifier)
    ).maybeSingle();

    if (data) {
      return unpackDatabaseGift(data);
    }
  } catch (err) {
    console.warn('Gift lookup note:', err);
  }

  return null;
}

export type OwnershipCheckResult =
  | {
      ok: true;
      user: AuthenticatedRequestUser & { userId: string };
      gift: Gift;
      isDemo: boolean;
    }
  | {
      ok: false;
      status: 401 | 403 | 404;
      error: string;
    };

/**
 * Deny-by-default ownership verification for mutating or private gift operations.
 * Requires authenticated, non-suspended user AND confirms resource ownership (or developer role).
 */
export async function requireGiftOwnership(
  request: NextRequest,
  identifier: string,
  options?: { allowDemoDuplicate?: boolean }
): Promise<OwnershipCheckResult> {
  const user = await resolveAuthenticatedUserFromRequest(request);
  if (user.suspended) {
    return { ok: false, status: 403, error: 'Account suspended. Action denied.' };
  }
  if (!user.authenticated || !user.userId) {
    return { ok: false, status: 401, error: 'Unauthorized: Please sign in to continue.' };
  }

  const gift = await findGiftBySlugOrId(identifier);
  if (!gift) {
    return { ok: false, status: 404, error: 'Gift not found.' };
  }

  const isDemo =
    gift.is_demo === true || gift.slug === 'demo' || gift.slug === 'demo-gift';
  const isOwner = Boolean(gift.owner_id && gift.owner_id === user.userId);
  const canAccess =
    isOwner || user.isDeveloper || Boolean(options?.allowDemoDuplicate && isDemo);

  if (!canAccess) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: You do not have permission to modify or access this gift.',
    };
  }

  return {
    ok: true,
    user: user as AuthenticatedRequestUser & { userId: string },
    gift,
    isDemo,
  };
}

export type AudioPathOwnershipResult =
  | { ok: true }
  | { ok: false; status: 400 | 403; error: string };

/**
 * Validates `custom_audio_storage_path` format and verifies object-level ownership
 * of the `gift-audio/<folderId>/<filename>` storage folder.
 */
export async function verifyAudioStoragePathOwnership(
  storagePath: string,
  userId: string,
  isDeveloper: boolean,
  expectedGiftId?: string
): Promise<AudioPathOwnershipResult> {
  if (!isSafeCustomStoragePath(storagePath)) {
    return { ok: false, status: 400, error: 'Invalid custom audio storage path.' };
  }

  if (isDeveloper) {
    return { ok: true };
  }

  const segments = storagePath.split('/');
  const folderId = segments[1] || '';

  if (folderId.startsWith('gift-draft-')) {
    if (!folderId.startsWith(`gift-draft-${userId}-`)) {
      return {
        ok: false,
        status: 403,
        error: 'Forbidden: You do not own this draft audio.',
      };
    }
    return { ok: true };
  }

  const gift = await findGiftBySlugOrId(folderId);
  if (!gift || gift.owner_id !== userId) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: You do not own this gift audio.',
    };
  }

  if (expectedGiftId && gift.id !== expectedGiftId) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Audio path belongs to a different gift.',
    };
  }

  return { ok: true };
}
