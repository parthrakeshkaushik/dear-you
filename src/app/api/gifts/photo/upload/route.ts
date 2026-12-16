import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getVerifiedUserFromCookies } from '@/lib/auth/server-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireGiftOwnership } from '@/lib/gifts/access-control';
import {
  ALLOWED_IMAGE_EXTENSIONS,
  MAX_UPLOAD_IMAGE_BYTES,
  detectImageMagicBytes,
  sanitizeUploadFilename,
} from '@/lib/security/file-security.mjs';
import { resolveIsolatedStorageFilePath } from '@/lib/security/isolated-storage.mjs';
import { withConcurrencySlot } from '@/lib/security/request-guards';
import { isSupabaseStorageConfigured } from '@/lib/photos/photo-storage-server';

export const dynamic = 'force-dynamic';

const PERMITTED_UPLOAD_IMAGE_MIMES = new Set([
  '',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/octet-stream',
]);

/**
 * POST /api/gifts/photo/upload
 * Authenticates the creator, validates binary image magic bytes + polyglot/malware checks,
 * stores in the private `gifts` Supabase Storage bucket (`gift-photos/<folder>/<file>`),
 * and returns a durable server-mediated URL that works across desktop, mobile, refresh, and incognito.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await getVerifiedUserFromCookies();
    if (!user) {
      return NextResponse.json(
        { error: 'Authentication required. Please sign in to upload photographs.' },
        { status: 401 }
      );
    }

    const slot = await withConcurrencySlot('photo-upload', 8, async () => {
      return handleAuthenticatedPhotoUpload(request, user);
    });
    return slot.ok ? slot.result : slot.response;
  } catch (error: any) {
    console.error('Photo upload error:', error);
    return NextResponse.json(
      { error: error.message || 'An unexpected error occurred while uploading the photograph.' },
      { status: 500 }
    );
  }
}

async function handleAuthenticatedPhotoUpload(
  request: NextRequest,
  user: { id: string; email?: string; role: string }
): Promise<NextResponse> {
  const formData = await request.formData();
  const rawFile = formData.get('file');
  const requestedGiftId = ((formData.get('giftId') as string) || '').trim();

  if (!rawFile || typeof rawFile === 'string' || typeof (rawFile as File).arrayBuffer !== 'function') {
    return NextResponse.json({ error: 'No image file provided.' }, { status: 400 });
  }
  const file = rawFile as File;

  // Verify gift ownership if uploading directly into an existing gift folder
  let folderId = `gift-draft-${user.id}-${Date.now()}`;
  if (requestedGiftId && !requestedGiftId.startsWith('gift-draft-')) {
    const cleanRequestedId = requestedGiftId.replace(/[^a-zA-Z0-9_-]/g, '');
    const ownership = await requireGiftOwnership(request, cleanRequestedId);
    if (!ownership.ok) {
      return NextResponse.json({ error: ownership.error }, { status: ownership.status });
    }
    folderId = ownership.gift.id;
  }

  // Server-side filename, extension, MIME, and byte size validation
  const filenameCheck = sanitizeUploadFilename(file.name, ALLOWED_IMAGE_EXTENSIONS);
  if (!filenameCheck.valid) {
    return NextResponse.json({ error: filenameCheck.error }, { status: 400 });
  }

  const declaredMime = (file.type || '').split(';')[0].trim().toLowerCase();
  if (!PERMITTED_UPLOAD_IMAGE_MIMES.has(declaredMime)) {
    return NextResponse.json(
      { error: `Unsupported image MIME type (${declaredMime}). Allowed formats: JPG, PNG, WebP, GIF.` },
      { status: 400 }
    );
  }

  if (file.size <= 0 || file.size > MAX_UPLOAD_IMAGE_BYTES) {
    return NextResponse.json(
      { error: 'Photograph must be non-empty and under 10 MB.' },
      { status: 400 }
    );
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const magicCheck = detectImageMagicBytes(buffer, MAX_UPLOAD_IMAGE_BYTES);
  if (!magicCheck.valid || !magicCheck.format || !magicCheck.mimeType) {
    return NextResponse.json(
      { error: magicCheck.error || 'Unsupported or corrupted image signature.' },
      { status: 400 }
    );
  }

  const normalizedExt = filenameCheck.extension === 'jpeg' ? 'jpg' : filenameCheck.extension;
  if (magicCheck.format !== normalizedExt) {
    return NextResponse.json(
      {
        error: `File extension (.${filenameCheck.extension}) does not match actual image format (${magicCheck.format}).`,
      },
      { status: 400 }
    );
  }

  const safeExt = magicCheck.format;
  const storageFileName = `${Date.now()}-${crypto.randomUUID()}.${safeExt}`;
  const storagePath = `gift-photos/${folderId}/${storageFileName}`;
  const storageConfigured = isSupabaseStorageConfigured();

  let persistedToSupabase = false;
  if (storageConfigured) {
    const supabaseAdmin = createAdminClient();
    const { error: uploadError } = await supabaseAdmin.storage
      .from('gifts')
      .upload(storagePath, buffer, {
        contentType: magicCheck.mimeType,
        upsert: false,
      });

    if (uploadError) {
      console.error('Supabase private photo upload failed:', uploadError.message);
      if (process.env.VERCEL === '1') {
        return NextResponse.json(
          { error: 'Cloud photograph storage failed. Please retry uploading this photo.' },
          { status: 500 }
        );
      }
    } else {
      persistedToSupabase = true;
    }
  }

  if (!persistedToSupabase) {
    const isolatedFilePath = resolveIsolatedStorageFilePath(storagePath);
    if (!isolatedFilePath) {
      return NextResponse.json({ error: 'Invalid isolated storage path.' }, { status: 400 });
    }
    fs.mkdirSync(path.dirname(isolatedFilePath), { recursive: true });
    fs.writeFileSync(isolatedFilePath, buffer);
  }

  const deliveryUrl = `/api/gifts/photo/preview?path=${encodeURIComponent(storagePath)}`;

  return NextResponse.json(
    {
      success: true,
      storage_path: storagePath,
      url: deliveryUrl,
      filename: filenameCheck.cleanName,
      format: safeExt,
      mime_type: magicCheck.mimeType,
      size_bytes: buffer.length,
    },
    { headers: { 'X-Content-Type-Options': 'nosniff' } }
  );
}
