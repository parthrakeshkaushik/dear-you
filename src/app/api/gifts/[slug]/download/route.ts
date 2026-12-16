import { NextRequest, NextResponse } from 'next/server';
import JSZip from 'jszip';
import { MOCK_GIFTS } from '@/lib/mock-data';
import { checkGiftExpiry } from '@/lib/expiry';
import { verifyRecipientToken, getRecipientCookieName } from '@/lib/auth/recipient-session';
import { isAuthorizedPreviewUser } from '@/lib/auth/roles';
import { generateOfflineCardHtml } from '@/lib/download/generate-offline-card';
import { createAdminClient } from '@/lib/supabase/admin';
import { unpackDatabaseGift } from '@/lib/gifts/access-control';
import { isCreatorSuspended } from '@/lib/gifts/creator-status';
import { evaluateRecipientGiftAccess } from '@/lib/gifts/recipient-access';
import {
  resolveSafePublicFilePath,
  isSafeCustomStoragePath,
  isSafeRemoteAssetUrl,
  SAFE_REMOTE_ASSET_MIME_TYPES,
} from '@/lib/security/path-and-url';
import {
  detectImageMagicBytes,
  scanBufferForMalwareAndPolyglots,
} from '@/lib/security/file-security.mjs';
import { validateAudioBufferMagicBytes } from '@/lib/audio/audio-utils';
import { loadCustomAudioBuffer } from '@/lib/audio/audio-storage-server';
import {
  extractPhotoStoragePath,
  loadPrivatePhotoBuffer,
  verifyPhotoReferencedByGift,
} from '@/lib/photos/photo-storage-server';
import { Gift } from '@/types/gift';
import { getMusicTrackById, DEFAULT_LIBRARY_TRACK } from '@/config/music-library';
import { consumeDistributedRateLimit, getClientIp } from '@/lib/security/rate-limiter';
import { withConcurrencySlot } from '@/lib/security/request-guards';
import { validateSlugParam } from '@/lib/security/query-validation';
import fs from 'node:fs/promises';
import path from 'node:path';
import dns from 'node:dns/promises';

const MAX_REMOTE_ASSET_BYTES = 10 * 1024 * 1024; // 10 MB cap per external asset

function verifyPackagedAssetBuffer(
  buffer: Buffer,
  declaredMime: string,
  expectedKind: 'image' | 'audio'
): { buffer: Buffer; contentType: string; ext: string } | null {
  if (!buffer || buffer.length === 0 || buffer.length > MAX_REMOTE_ASSET_BYTES) {
    return null;
  }

  const scan = scanBufferForMalwareAndPolyglots(buffer, expectedKind);
  if (!scan.clean) {
    return null;
  }

  if (expectedKind === 'audio') {
    const audioCheck = validateAudioBufferMagicBytes(buffer);
    if (!audioCheck.valid || !audioCheck.detectedFormat) {
      return null;
    }
    return {
      buffer,
      contentType: audioCheck.detectedFormat === 'm4a' ? 'audio/mp4' : 'audio/mpeg',
      ext: audioCheck.detectedFormat,
    };
  }

  const imgCheck = detectImageMagicBytes(buffer, MAX_REMOTE_ASSET_BYTES);
  if (!imgCheck.valid || !imgCheck.format || !imgCheck.mimeType) {
    return null;
  }

  return {
    buffer,
    contentType: imgCheck.mimeType || declaredMime,
    ext: imgCheck.format,
  };
}

/**
 * Robust asset fetcher: handles base64 data URIs, safe public files, and SSRF-checked remote URLs.
 * Verifies decoded binary magic bytes and scans buffers before packaging into offline archives.
 */
async function fetchAssetBuffer(
  assetUrl: string,
  _baseOrigin?: string,
  expectedKind: 'image' | 'audio' = 'image'
): Promise<{ buffer: Buffer; contentType: string; ext: string } | null> {
  try {
    if (!assetUrl) return null;

    // 1. Data URI (passive raster image or audio base64 only — never SVG/HTML)
    if (assetUrl.startsWith('data:')) {
      const match = assetUrl
        .trim()
        .match(/^data:((?:image\/(?:png|jpeg|jpg|webp|gif))|(?:audio\/(?:mpeg|mp3|mp4|x-m4a)));base64,([a-zA-Z0-9+/=]+)$/i);
      if (!match) return null;

      const declaredMime = match[1].toLowerCase();
      const base64Data = match[2];
      const estimatedBytes = Math.floor((base64Data.length * 3) / 4);
      if (estimatedBytes > MAX_REMOTE_ASSET_BYTES + 64) {
        return null;
      }

      const rawBuf = Buffer.from(base64Data, 'base64');
      return verifyPackagedAssetBuffer(rawBuf, declaredMime, expectedKind);
    }

    // 2. Local public file (strictly confined inside public/)
    if (assetUrl.startsWith('/') && !assetUrl.startsWith('//')) {
      const localPath = resolveSafePublicFilePath(assetUrl);
      if (localPath) {
        try {
          const buffer = await fs.readFile(localPath);
          const ext = path.extname(localPath).toLowerCase().replace('.', '');
          const declaredMime =
            ext === 'png'
              ? 'image/png'
              : ext === 'webp'
              ? 'image/webp'
              : ext === 'gif'
              ? 'image/gif'
              : ext === 'mp3'
              ? 'audio/mpeg'
              : ext === 'm4a'
              ? 'audio/mp4'
              : 'image/jpeg';
          return verifyPackagedAssetBuffer(buffer, declaredMime, expectedKind);
        } catch {
          return null;
        }
      }
      return null;
    }

    // 3. Remote URL (http / https) with anti-SSRF, DNS-rebinding, redirect, MIME & magic-byte hardening
    if (isSafeRemoteAssetUrl(assetUrl)) {
      const parsed = new URL(assetUrl);
      const hostname = parsed.hostname.replace(/^\[|\]$/g, '');

      // Resolve DNS records and reject private/loopback/link-local targets
      try {
        const resolved = await dns.lookup(hostname, { all: true });
        if (
          resolved.length === 0 ||
          resolved.some((r) => !isSafeRemoteAssetUrl(`https://${r.address.includes(':') ? `[${r.address}]` : r.address}`))
        ) {
          return null;
        }
      } catch {
        return null;
      }

      const res = await fetch(assetUrl, {
        headers: { 'User-Agent': 'DearYou-OfflineAssetPackager/1.0' },
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      });

      // Refuse HTTP 3xx redirects to prevent SSRF redirect bypasses
      if (!res.ok || (res.status >= 300 && res.status < 400)) {
        return null;
      }

      const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!SAFE_REMOTE_ASSET_MIME_TYPES.has(contentType)) {
        return null;
      }

      const declaredLength = Number(res.headers.get('content-length') || 0);
      if (declaredLength > MAX_REMOTE_ASSET_BYTES) {
        return null;
      }

      const arrayBuffer = await res.arrayBuffer();
      if (arrayBuffer.byteLength > MAX_REMOTE_ASSET_BYTES) {
        return null;
      }

      return verifyPackagedAssetBuffer(Buffer.from(arrayBuffer), contentType, expectedKind);
    }

    return null;
  } catch (err) {
    console.warn('Asset fetch notice for URL:', assetUrl, err);
    return null;
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: { slug: string } }
) {
  const slugCheck = validateSlugParam(params.slug);
  if (!slugCheck.valid) {
    return NextResponse.json({ error: 'Invalid gift slug format.' }, { status: 400 });
  }
  const slug = slugCheck.normalized;

  const clientIp = getClientIp(request);
  const dlRate = await consumeDistributedRateLimit(`dl:${clientIp}:${slug}`, 25, 60 * 1000);
  if (!dlRate.allowed) {
    return NextResponse.json(
      { error: `Too many download attempts. Please wait ${dlRate.retryAfterSeconds || 60} seconds.` },
      { status: 429, headers: { 'Retry-After': String(dlRate.retryAfterSeconds || 60) } }
    );
  }

  const slot = await withConcurrencySlot('zip-export', 8, async () => {
    return handleGiftDownload(request, slug, clientIp);
  });
  return slot.ok ? slot.result : slot.response;
}

async function handleGiftDownload(
  request: NextRequest,
  slug: string,
  clientIp: string
): Promise<NextResponse> {
  try {
    // 1. Fetch gift from Supabase database first, fallback to mock data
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
    } catch (dbErr) {
      console.warn('Database query note in download route:', dbErr);
    }

    if (!gift) {
      gift = MOCK_GIFTS[slug] || null;
    }

    if (!gift) {
      return NextResponse.json({ error: 'Gift not found' }, { status: 404 });
    }

    // 2. Evaluate Moderation, Deletion, Creator Suspension, and Status
    const creatorSuspended = await isCreatorSuspended(gift.owner_id);
    const accessEval = evaluateRecipientGiftAccess(gift, creatorSuspended);
    if (!accessEval.allowed) {
      if (accessEval.httpStatus === 404) {
        return NextResponse.json({ error: 'Gift not found' }, { status: 404 });
      }
      return NextResponse.json(
        {
          error: accessEval.message,
          unavailableReason: accessEval.reason,
          isUnavailable: true,
        },
        { status: accessEval.httpStatus }
      );
    }

    // 4. Strict Server-Side Expiry Enforcement
    const expiry = checkGiftExpiry(gift.expiry_enabled, gift.expires_at, gift.expiry_timezone);
    if (expiry.isExpired) {
      return NextResponse.json(
        {
          error:
            'This online gift has expired and cannot be downloaded online. However, if you previously downloaded an offline package, that saved copy can still be opened on your device.',
          isExpired: true,
        },
        { status: 410 }
      );
    }

    // 5. Password Protection Check
    const cookieName = getRecipientCookieName(slug);
    const token = request.cookies.get(cookieName)?.value;
    const wantsPreview = request.nextUrl.searchParams.get('preview') === 'true';

    let isAuthorizedPreview = false;
    if (wantsPreview) {
      const authPreview = await isAuthorizedPreviewUser(request, gift.owner_id);
      isAuthorizedPreview = authPreview.isAuthorized;
    }

    let hasAccess = false;
    let isPasswordRevoked = false;
    if (token) {
      const authCheck = await verifyRecipientToken(
        token,
        gift.id,
        gift.password_version || 1,
        slug
      );
      hasAccess = authCheck.valid;
      isPasswordRevoked = !!authCheck.passwordRevoked;
    }

    if (gift.password_hash && !hasAccess && !isAuthorizedPreview) {
      const response = NextResponse.json(
        {
          error: isPasswordRevoked
            ? 'The card password has been updated. Please enter the new password to continue.'
            : 'Password verification required to download this gift.',
          requiresPassword: true,
          passwordRevoked: isPasswordRevoked,
        },
        { status: 401 }
      );
      if (isPasswordRevoked) {
        response.cookies.set(cookieName, '', { path: '/', maxAge: 0 });
      }
      return response;
    }

    // 6. Initialize ZIP archive
    const zip = new JSZip();
    const baseOrigin = request.nextUrl.origin;

    // Clone gift for offline packaging with rewritten relative asset paths
    const packagedGift: Gift = JSON.parse(JSON.stringify(gift));

    // A. Package Cover Photograph
    if (gift.cover_image) {
      const coverAsset = await fetchAssetBuffer(gift.cover_image, baseOrigin, 'image');
      if (coverAsset) {
        const fileName = `cover.${coverAsset.ext}`;
        zip.file(`assets/images/${fileName}`, coverAsset.buffer);
        packagedGift.cover_image = `./assets/images/${fileName}`;
      }
    }

    // B. Package Memories & Photos (Private storage or verified external asset)
    if (Array.isArray(gift.memories) && gift.memories.length > 0) {
      for (let i = 0; i < gift.memories.length; i++) {
        const memory = gift.memories[i];
        if (memory?.image_path) {
          let photoAsset: { buffer: Buffer; contentType: string; ext: string } | null = null;
          const privatePhotoPath = extractPhotoStoragePath(memory.image_path);
          if (privatePhotoPath && verifyPhotoReferencedByGift(gift, privatePhotoPath)) {
            const loaded = await loadPrivatePhotoBuffer(privatePhotoPath);
            if (loaded) {
              photoAsset = {
                buffer: loaded.buffer,
                contentType: loaded.mimeType,
                ext: loaded.ext,
              };
            }
          } else {
            photoAsset = await fetchAssetBuffer(memory.image_path, baseOrigin, 'image');
          }
          if (photoAsset) {
            const fileName = `photo-${i + 1}.${photoAsset.ext}`;
            zip.file(`assets/images/${fileName}`, photoAsset.buffer);
            if (packagedGift.memories && packagedGift.memories[i]) {
              packagedGift.memories[i].image_path = `./assets/images/${fileName}`;
            }
          }
        }
      }
    }

    // C. Package Background Audio (strictly independent per gift)
    const isMusicEnabled =
      gift.music_enabled !== false &&
      gift.music_source !== 'none' &&
      (Boolean(gift.music_url) || Boolean(gift.library_track_id) || Boolean(gift.custom_audio_storage_path));

    if (!isMusicEnabled) {
      packagedGift.music_url = undefined;
      packagedGift.music_enabled = false;
      packagedGift.music_source = 'none';
    } else {
      let audioBuffer: Buffer | null = null;
      let audioExt = 'mp3';

      // 1. Uploaded Custom Audio: Fetch from Supabase Private Storage or Isolated Server Storage
      if (gift.music_source === 'upload' && gift.custom_audio_storage_path && isSafeCustomStoragePath(gift.custom_audio_storage_path)) {
        if (gift.custom_audio_storage_path.endsWith('.m4a')) audioExt = 'm4a';
        audioBuffer = await loadCustomAudioBuffer(gift.custom_audio_storage_path);
      }

      // 2. Library Track or URL fallback
      if (!audioBuffer) {
        const track = getMusicTrackById(gift.library_track_id) || DEFAULT_LIBRARY_TRACK;
        const targetUrl = track?.audio_url || gift.music_url || '/audio/gentle-moments.mp3';
        const audioAsset = await fetchAssetBuffer(targetUrl, baseOrigin, 'audio');
        if (audioAsset) {
          audioBuffer = audioAsset.buffer;
          audioExt = audioAsset.ext === 'm4a' ? 'm4a' : 'mp3';
        }
      }

      if (audioBuffer) {
        const fileName = `background.${audioExt}`;
        zip.file(`assets/audio/${fileName}`, audioBuffer);
        packagedGift.music_url = `./assets/audio/${fileName}`;
        packagedGift.music_enabled = true;
      } else {
        packagedGift.music_url = undefined;
      }
    }

    // D. Package Structured Gift Data (Sanitized of password hashes)
    const sanitizedGiftData = {
      id: gift.id,
      title: gift.title,
      slug: gift.slug,
      recipient_name: gift.recipient_name,
      event_type: gift.event_type,
      event_date: gift.event_date,
      introduction: gift.introduction,
      welcome_heading: gift.welcome_heading,
      welcome_message: gift.welcome_message,
      welcome_button_text: gift.welcome_button_text,
      selected_theme: gift.selected_theme,
      theme_config: gift.theme_config,
      gift_box_message: gift.gift_box_message,
      scratch_card_hidden_text: gift.scratch_card_hidden_text,
      closing_message: gift.closing_message,
      music_enabled: packagedGift.music_enabled,
      music_source: packagedGift.music_source,
      music_url: packagedGift.music_url,
      music_title: packagedGift.music_title,
      playback_start_time: packagedGift.playback_start_time,
      playback_end_time: packagedGift.playback_end_time,
      loop_enabled: packagedGift.loop_enabled,
      memories: packagedGift.memories || [],
      timeline_entries: gift.timeline_entries || [],
      quiz_questions: gift.quiz_questions || [],
      secret_messages: gift.secret_messages || [],
      letters: gift.letters || [],
      wishes: gift.wishes || [],
      created_at: gift.created_at,
      exported_at: new Date().toISOString(),
      platform: 'Dear You (https://dear-you-wine.vercel.app)',
    };
    zip.file('data/gift-data.json', JSON.stringify(sanitizedGiftData, null, 2));

    // E. Generate Standalone Offline HTML with rewritten relative asset paths
    const offlineHtml = generateOfflineCardHtml(packagedGift);
    zip.file('index.html', offlineHtml);

    // F. Package Detailed README.txt with permanent offline disclosure
    const readmeContent = `======================================================================
DEAR YOU — PERMANENT PERSONAL KEEPSAKE PACKAGE
Special Surprise Crafted for: ${gift.recipient_name}
Title: ${gift.title}
Created on Dear You • https://dear-you-wine.vercel.app
======================================================================

Dear ${gift.recipient_name},

This package contains your permanent, self-contained offline memory book.

FOLDER CONTENTS:
- index.html: Double-click to open your interactive memory book in any web browser.
- assets/images/: All original photographs and memory cards safely preserved offline.
- assets/audio/: Preserved background music (if included in your gift).
- data/gift-data.json: Complete structured keepsake data.
- README.txt: This instructions and guarantee file.

PERMANENT OFFLINE GUARANTEE:
- 100% Offline: This gift is completely self-contained on your device. You can open and enjoy it anytime without an internet connection.
- Permanent Keepsake: Once downloaded, this offline copy is yours forever. It cannot be remotely expired, edited, revoked, or deleted by anyone, even if the online link reaches its scheduled conclusion.
- Safe Preservation: You may freely copy this folder to a USB drive, your phone/tablet/computer, or your personal cloud storage (Google Drive, iCloud, OneDrive) to preserve these memories for a lifetime.

HOW TO EXPLORE:
1. Double-click the "index.html" file.
2. It will open in your default browser (Chrome, Safari, Edge, Firefox, etc.).
3. Interact with the gift: unwrap the surprise box, scratch to reveal secret messages, view photos in the lightbox, answer quiz questions, and read personal letters!

Crafted with love on Dear You.
`;
    zip.file('README.txt', readmeContent);

    // Generate ZIP file buffer
    const zipUint8Array = await zip.generateAsync({
      type: 'uint8array',
      compression: 'DEFLATE',
      compressionOptions: { level: 9 },
    });

    // 7. Update Download Count & Audit Log
    try {
      gift.download_count = (gift.download_count || 0) + 1;
      gift.last_downloaded_at = new Date().toISOString();

      const supabaseAdmin = createAdminClient();
      await supabaseAdmin
        .from('gifts')
        .update({
          download_count: gift.download_count,
          last_downloaded_at: gift.last_downloaded_at,
        })
        .eq('id', gift.id);

      await supabaseAdmin.from('developer_audit_logs').insert({
        developer_email: 'recipient@download',
        action_type: 'gift_downloaded',
        target_gift_id: gift.id,
        target_gift_title: gift.title,
        details: {
          recipient_name: gift.recipient_name,
          slug: gift.slug,
          format: 'zip',
          photos_bundled: gift.memories?.length || 0,
        },
        ip_address: clientIp,
      });
    } catch (dbErr) {
      console.warn('Download tracking notice:', dbErr);
    }

    // 8. Stream ZIP download to recipient with sanitized filename & nosniff headers
    const safeSlug = (gift.slug || 'keepsake').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64);
    return new NextResponse(zipUint8Array as any, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="dear-you-${safeSlug}-keepsake.zip"`,
        'Cache-Control': 'no-store, must-revalidate',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Length': zipUint8Array.byteLength.toString(),
      },
    });
  } catch (error: any) {
    console.error('Download card error:', error);
    return NextResponse.json(
      { error: error.message || 'An error occurred while generating download package.' },
      { status: 500 }
    );
  }
}
