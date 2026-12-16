import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs';
import { createAdminClient } from '@/lib/supabase/admin';
import { MOCK_GIFTS } from '@/lib/mock-data';
import { getMusicTrackById, DEFAULT_LIBRARY_TRACK } from '@/config/music-library';
import { unpackDatabaseGift } from '@/lib/gifts/access-control';
import { isCreatorSuspended } from '@/lib/gifts/creator-status';
import { evaluateRecipientGiftAccess } from '@/lib/gifts/recipient-access';
import { checkGiftExpiry } from '@/lib/expiry';
import { verifyRecipientToken, getRecipientCookieName } from '@/lib/auth/recipient-session';
import { isAuthorizedPreviewUser } from '@/lib/auth/roles';
import { loadCustomAudioBuffer, streamAudioResponse } from '@/lib/audio/audio-storage-server';
import { isSafeCustomStoragePath, resolveSafePublicFilePath } from '@/lib/security/path-and-url';
import { Gift } from '@/types/gift';

export const dynamic = 'force-dynamic';

/**
 * GET /api/gifts/[slug]/audio
 * Streams the dedicated, authorized background audio for an unlocked recipient gift
 * (or authorized owner/developer preview).
 * Enforces moderation, creator status, expiry, password gate, and safe file paths.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { slug: string } }
) {
  try {
    const { slug } = params;

    // 1. Fetch Gift
    let gift: Gift | null = null;
    try {
      const supabaseAdmin = createAdminClient();
      const { data, error } = await supabaseAdmin
        .from('gifts')
        .select('*')
        .eq('slug', slug)
        .maybeSingle();

      if (data && !error) {
        gift = unpackDatabaseGift(data);
      }
    } catch {}

    if (!gift) {
      gift = MOCK_GIFTS[slug] || null;
    }

    if (!gift) {
      return NextResponse.json({ error: 'Gift not found.' }, { status: 404 });
    }

    // 2. Check Authorization (Preview vs Recipient)
    const wantsPreview = request.nextUrl.searchParams.get('preview') === 'true';
    let isAuthorizedPreview = false;
    if (wantsPreview) {
      const authPreview = await isAuthorizedPreviewUser(request, gift.owner_id);
      isAuthorizedPreview = authPreview.isAuthorized;
    }

    if (gift.moderation_status === 'deleted' || gift.deleted_at) {
      return NextResponse.json({ error: 'Gift not found.' }, { status: 404 });
    }

    if (!isAuthorizedPreview) {
      const suspended = await isCreatorSuspended(gift.owner_id);
      const accessEval = evaluateRecipientGiftAccess(gift, suspended);
      if (!accessEval.allowed) {
        return NextResponse.json(
          { error: accessEval.httpStatus === 404 ? 'Gift not found.' : accessEval.message },
          { status: accessEval.httpStatus }
        );
      }

      const expiry = checkGiftExpiry(gift.expiry_enabled, gift.expires_at, gift.expiry_timezone);
      if (expiry.isExpired) {
        return NextResponse.json({ error: 'Gift has expired.' }, { status: 410 });
      }

      const isDemo = gift.is_demo === true || slug === 'demo' || slug === 'demo-gift';
      if (gift.password_hash && !isDemo) {
        const cookieName = getRecipientCookieName(slug);
        const token = request.cookies.get(cookieName)?.value;
        let hasAccess = false;
        if (token) {
          const authCheck = await verifyRecipientToken(
            token,
            gift.id,
            gift.password_version || 1,
            slug
          );
          hasAccess = authCheck.valid;
        }
        if (!hasAccess) {
          return NextResponse.json(
            { error: 'Unauthorized: Gift is password protected.' },
            { status: 401 }
          );
        }
      }
    }

    // 3. Check if music is disabled
    const musicSource = gift.music_source || (gift.music_url ? 'library' : 'none');
    const isEnabled = gift.music_enabled !== false && musicSource !== 'none';

    if (!isEnabled) {
      return new NextResponse(null, { status: 404, statusText: 'No Music Configured' });
    }

    let audioBuffer: Buffer | null = null;
    let contentType = 'audio/mpeg';

    // 4. Resolve Custom Upload safely (private Supabase Storage or isolated .private-storage/)
    if (musicSource === 'upload' && gift.custom_audio_storage_path) {
      const storagePath = gift.custom_audio_storage_path;
      if (!isSafeCustomStoragePath(storagePath)) {
        return NextResponse.json({ error: 'Invalid audio storage path.' }, { status: 400 });
      }

      if (storagePath.endsWith('.m4a')) {
        contentType = 'audio/mp4';
      }

      audioBuffer = await loadCustomAudioBuffer(storagePath);
    }

    // 5. Resolve Library Track (strictly confined inside public/audio)
    if (!audioBuffer) {
      const track = getMusicTrackById(gift.library_track_id) || DEFAULT_LIBRARY_TRACK;
      const audioUrl = track?.audio_url || '/audio/gentle-moments.mp3';
      const cleanRel = audioUrl.replace(/^\/+audio\/+/, '');
      const localAudioFile = resolveSafePublicFilePath(cleanRel, 'audio');

      if (localAudioFile && fs.existsSync(localAudioFile)) {
        audioBuffer = fs.readFileSync(localAudioFile);
      }
    }

    if (!audioBuffer || audioBuffer.length === 0) {
      return new NextResponse(null, { status: 404, statusText: 'Audio Not Found' });
    }

    const safeExt = contentType === 'audio/mp4' ? 'm4a' : 'mp3';
    return streamAudioResponse(request, audioBuffer, contentType, `keepsake-${slug}.${safeExt}`);
  } catch (error: any) {
    console.error('Audio streaming error:', error);
    return new NextResponse(null, { status: 500, statusText: 'Audio Stream Error' });
  }
}
