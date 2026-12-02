import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs';
import { createAdminClient } from '@/lib/supabase/admin';
import { validateAudioBufferMagicBytes } from '@/lib/audio/audio-utils';
import { isSafeCustomStoragePath, resolveSafePublicFilePath } from '@/lib/security/path-and-url';
import { resolveIsolatedStorageFilePath } from '@/lib/security/isolated-storage.mjs';

/**
 * Loads a custom uploaded audio file from Supabase private storage or isolated non-executable
 * server storage (`.private-storage/`), verifying path containment and audio magic bytes.
 */
export async function loadCustomAudioBuffer(storagePath: string): Promise<Buffer | null> {
  if (!isSafeCustomStoragePath(storagePath)) {
    return null;
  }

  let audioBuffer: Buffer | null = null;

  // 1. Primary: Supabase private storage bucket
  try {
    const supabaseAdmin = createAdminClient();
    const { data: blobData, error: dlErr } = await supabaseAdmin.storage
      .from('gifts')
      .download(storagePath);

    if (blobData && !dlErr) {
      audioBuffer = Buffer.from(await blobData.arrayBuffer());
    }
  } catch (err) {
    console.warn('Supabase storage download note:', err);
  }

  // 2. Isolated non-executable local storage (`.private-storage/`)
  if (!audioBuffer) {
    const isolatedPath = resolveIsolatedStorageFilePath(storagePath);
    if (isolatedPath && fs.existsSync(isolatedPath)) {
      audioBuffer = fs.readFileSync(isolatedPath);
    }
  }

  // 3. Read-only legacy fallback inside public/uploads/audio if present
  if (!audioBuffer) {
    const relativePart = storagePath.replace('gift-audio/', '');
    const legacyPath = resolveSafePublicFilePath(relativePart, 'uploads/audio');
    if (legacyPath && fs.existsSync(legacyPath)) {
      audioBuffer = fs.readFileSync(legacyPath);
    }
  }

  if (!audioBuffer || audioBuffer.length === 0) {
    return null;
  }

  // Re-verify magic bytes & malware scan before serving bytes back to browsers
  const magicCheck = validateAudioBufferMagicBytes(audioBuffer);
  if (!magicCheck.valid) {
    console.warn(`Blocked unsafe audio payload in storage (${storagePath}):`, magicCheck.error);
    return null;
  }

  return audioBuffer;
}

/**
 * Streams an audio buffer with HTTP Range (206) support and defensive download headers
 * (`X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`).
 */
export function streamAudioResponse(
  request: NextRequest,
  audioBuffer: Buffer,
  contentType: string,
  safeDownloadName: string = 'keepsake-audio.mp3'
): NextResponse {
  const totalSize = audioBuffer.length;
  const cleanName = safeDownloadName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const baseHeaders: Record<string, string> = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Disposition': `inline; filename="${cleanName}"`,
  };

  const rangeHeader = request.headers.get('range');
  if (rangeHeader) {
    const parts = rangeHeader.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;

    if (
      isNaN(start) ||
      isNaN(end) ||
      start < 0 ||
      start >= totalSize ||
      end >= totalSize ||
      start > end
    ) {
      return new NextResponse(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${totalSize}`,
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    const chunk = audioBuffer.subarray(start, end + 1);
    return new NextResponse(new Uint8Array(chunk), {
      status: 206,
      headers: {
        ...baseHeaders,
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Content-Length': chunk.length.toString(),
      },
    });
  }

  return new NextResponse(new Uint8Array(audioBuffer), {
    status: 200,
    headers: {
      ...baseHeaders,
      'Content-Length': totalSize.toString(),
    },
  });
}
