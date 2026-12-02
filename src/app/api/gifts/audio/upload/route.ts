import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getVerifiedUserFromCookies } from '@/lib/auth/server-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  MAX_AUDIO_FILE_SIZE_BYTES,
  MAX_AUDIO_DURATION_SECONDS,
  validateAudioBufferMagicBytes,
} from '@/lib/audio/audio-utils';
import {
  ALLOWED_AUDIO_EXTENSIONS,
  sanitizeUploadFilename,
} from '@/lib/security/file-security.mjs';
import { resolveIsolatedStorageFilePath } from '@/lib/security/isolated-storage.mjs';
import { withConcurrencySlot } from '@/lib/security/request-guards';
import { MOCK_GIFTS } from '@/lib/mock-data';

export const dynamic = 'force-dynamic';

const PERMITTED_UPLOAD_AUDIO_MIMES = new Set([
  '',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/aac',
  'application/octet-stream',
]);

/**
 * POST /api/gifts/audio/upload
 * Securely uploads a creator's personal audio file for an individual gift.
 * Enforces authentication, creator ownership, magic byte format validation,
 * size <= 10MB, duration <= 5 minutes, and legal confirmation.
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Authenticate creator session
    const user = await getVerifiedUserFromCookies();
    if (!user) {
      return NextResponse.json(
        { error: 'Authentication required. Please sign in to upload audio.' },
        { status: 401 }
      );
    }

    const slot = await withConcurrencySlot('audio-upload', 8, async () => {
      return handleAuthenticatedAudioUpload(request, user);
    });
    return slot.ok ? slot.result : slot.response;
  } catch (error: any) {
    console.error('Audio upload error:', error);
    return NextResponse.json(
      { error: error.message || 'An unexpected error occurred during audio upload.' },
      { status: 500 }
    );
  }
}

async function handleAuthenticatedAudioUpload(
  request: NextRequest,
  user: { id: string; email?: string; role: string }
): Promise<NextResponse> {
  try {
    // 2. Parse Multipart Form Data
    const formData = await request.formData();
    const rawFile = formData.get('file');
    const requestedGiftId = (formData.get('giftId') as string) || '';
    const giftId = requestedGiftId && !requestedGiftId.startsWith('gift-draft-')
      ? requestedGiftId.replace(/[^a-zA-Z0-9_-]/g, '')
      : `gift-draft-${user.id}-${Date.now()}`;
    const reportedDuration = parseFloat((formData.get('duration') as string) || '0');
    const legalConfirmed = formData.get('legalConfirmed') === 'true';

    if (!rawFile || typeof rawFile === 'string' || typeof (rawFile as File).arrayBuffer !== 'function') {
      return NextResponse.json({ error: 'No audio file provided.' }, { status: 400 });
    }
    const file = rawFile as File;

    // 3. Verify Mandatory Legal Rights Confirmation
    if (!legalConfirmed) {
      return NextResponse.json(
        {
          error:
            'You must confirm that you have the right or permission to use and share this audio.',
        },
        { status: 400 }
      );
    }

    // 4. Server-Side Filename, Extension, MIME, Size & Duration Validation
    const filenameCheck = sanitizeUploadFilename(file.name, ALLOWED_AUDIO_EXTENSIONS);
    if (!filenameCheck.valid) {
      return NextResponse.json({ error: filenameCheck.error }, { status: 400 });
    }

    const declaredMime = (file.type || '').split(';')[0].trim().toLowerCase();
    if (!PERMITTED_UPLOAD_AUDIO_MIMES.has(declaredMime)) {
      return NextResponse.json(
        { error: `Disallowed file content type (${declaredMime}). Only MP3 and M4A audio files are permitted.` },
        { status: 400 }
      );
    }

    if (file.size < 12) {
      return NextResponse.json({ error: 'Uploaded audio file is empty or truncated.' }, { status: 400 });
    }

    if (file.size > MAX_AUDIO_FILE_SIZE_BYTES) {
      return NextResponse.json(
        {
          error: `Audio file size (${(file.size / (1024 * 1024)).toFixed(1)} MB) exceeds the maximum limit of 10 MB.`,
        },
        { status: 400 }
      );
    }

    // 5. Validate Reported Duration
    if (!Number.isFinite(reportedDuration) || reportedDuration < 0 || reportedDuration > MAX_AUDIO_DURATION_SECONDS + 2) {
      return NextResponse.json(
        {
          error: `Audio duration (${Math.floor(Math.max(0, reportedDuration) / 60)}m ${Math.floor(Math.max(0, reportedDuration) % 60)}s) exceeds the maximum allowed limit of 5 minutes.`,
        },
        { status: 400 }
      );
    }

    // 6. Strict Ownership Check when uploading to a target giftId
    if (!giftId.startsWith(`gift-draft-${user.id}-`)) {
      let existingOwnerId: string | null | undefined = undefined;
      let foundGift = false;

      const memGift = Object.values(MOCK_GIFTS).find((g) => g.id === giftId);
      if (memGift) {
        foundGift = true;
        existingOwnerId = memGift.owner_id;
      } else {
        try {
          const supabaseAdmin = createAdminClient();
          const { data: existingDbGift } = await supabaseAdmin
            .from('gifts')
            .select('id, owner_id')
            .eq('id', giftId)
            .maybeSingle();

          if (existingDbGift) {
            foundGift = true;
            existingOwnerId = existingDbGift.owner_id;
          }
        } catch {}
      }

      // Deny-by-default if target gift belongs to someone else or does not exist (unless developer)
      if (foundGift) {
        if (existingOwnerId !== user.id && user.role !== 'developer') {
          return NextResponse.json(
            { error: 'Unauthorized. You do not own this gift record.' },
            { status: 403 }
          );
        }
      } else if (user.role !== 'developer') {
        return NextResponse.json(
          { error: 'Forbidden: Target gift record not found or unauthorized.' },
          { status: 403 }
        );
      }
    }

    // 7. Read File Buffer, Validate Real Magic Bytes & Scan for Malware / Polyglots
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const magicCheck = validateAudioBufferMagicBytes(buffer);
    if (!magicCheck.valid || !magicCheck.detectedFormat) {
      return NextResponse.json({ error: magicCheck.error || 'Invalid audio signature.' }, { status: 400 });
    }

    // Reject spoofed extension mismatches (e.g., an MP3 renamed as malicious.m4a or vice versa)
    if (magicCheck.detectedFormat !== filenameCheck.extension) {
      return NextResponse.json(
        {
          error: `File extension (.${filenameCheck.extension}) does not match verified audio signature (${magicCheck.detectedFormat}).`,
        },
        { status: 400 }
      );
    }

    const safeExt = magicCheck.detectedFormat;
    const cleanOrigName = filenameCheck.cleanName;
    const storageFileName = `${Date.now()}-${crypto.randomUUID()}.${safeExt}`;
    const storagePath = `gift-audio/${giftId}/${storageFileName}`;

    let resolvedPlaybackUrl: string | null = null;

    // 8. Attempt Private Supabase Storage Upload
    try {
      const supabaseAdmin = createAdminClient();
      const { error: uploadError } = await supabaseAdmin.storage
        .from('gifts')
        .upload(storagePath, buffer, {
          contentType: safeExt === 'm4a' ? 'audio/mp4' : 'audio/mpeg',
          upsert: false,
        });

      if (!uploadError) {
        // Create signed URL valid for 24 hours for live editing preview
        const { data: signedData } = await supabaseAdmin.storage
          .from('gifts')
          .createSignedUrl(storagePath, 60 * 60 * 24);

        if (signedData?.signedUrl) {
          resolvedPlaybackUrl = signedData.signedUrl;
        }
      } else {
        console.warn('Supabase storage upload note:', uploadError.message);
      }
    } catch (storageErr) {
      console.warn('Storage connection note:', storageErr);
    }

    // 9. Isolated Non-Executable Local Fallback Persistence (strictly outside public/ webroot)
    if (!resolvedPlaybackUrl) {
      const isolatedFilePath = resolveIsolatedStorageFilePath(storagePath);
      if (!isolatedFilePath) {
        return NextResponse.json({ error: 'Invalid isolated storage path.' }, { status: 400 });
      }
      fs.mkdirSync(path.dirname(isolatedFilePath), { recursive: true });
      fs.writeFileSync(isolatedFilePath, buffer);
      resolvedPlaybackUrl = `/api/gifts/audio/preview?path=${encodeURIComponent(storagePath)}`;
    }

    return NextResponse.json(
      {
        success: true,
        storage_path: storagePath,
        filename: cleanOrigName,
        duration: Math.round(reportedDuration || 180),
        audio_url: resolvedPlaybackUrl,
        format: safeExt,
        size_bytes: buffer.length,
      },
      { headers: { 'X-Content-Type-Options': 'nosniff' } }
    );
  } catch (error: any) {
    console.error('Audio upload error:', error);
    return NextResponse.json(
      { error: error.message || 'An unexpected error occurred during audio upload.' },
      { status: 500 }
    );
  }
}
