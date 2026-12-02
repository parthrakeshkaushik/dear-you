import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs';
import { getVerifiedUserFromCookies } from '@/lib/auth/server-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { verifyAudioStoragePathOwnership } from '@/lib/gifts/access-control';
import { resolveIsolatedStorageFilePath } from '@/lib/security/isolated-storage.mjs';
import { resolveSafePublicFilePath } from '@/lib/security/path-and-url';

export const dynamic = 'force-dynamic';

/**
 * POST /api/gifts/audio/delete
 * Safely deletes an unreferenced or replaced custom audio file.
 * Deny-by-default: Validates path formatting and strictly verifies creator ownership
 * of the underlying draft or gift record before deleting.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await getVerifiedUserFromCookies();
    if (!user) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    const { storage_path } = body;

    if (!storage_path || typeof storage_path !== 'string') {
      return NextResponse.json({ error: 'storage_path is required.' }, { status: 400 });
    }

    // Security & object-level ownership check for `gift-audio/<folderId>/<filename>`
    const audioAuth = await verifyAudioStoragePathOwnership(
      storage_path,
      user.id,
      user.role === 'developer'
    );
    if (!audioAuth.ok) {
      return NextResponse.json(
        { error: audioAuth.error },
        { status: audioAuth.status }
      );
    }

    // 1. Remove from Supabase Storage
    try {
      const supabaseAdmin = createAdminClient();
      await supabaseAdmin.storage.from('gifts').remove([storage_path]);
    } catch (err) {
      console.warn('Storage deletion warning:', err);
    }

    // 2. Remove from isolated server storage (and legacy public/uploads/audio if present)
    try {
      const isolatedPath = resolveIsolatedStorageFilePath(storage_path);
      if (isolatedPath && fs.existsSync(isolatedPath)) {
        fs.unlinkSync(isolatedPath);
      }
      const relativePart = storage_path.replace('gift-audio/', '');
      const legacyPath = resolveSafePublicFilePath(relativePart, 'uploads/audio');
      if (legacyPath && fs.existsSync(legacyPath)) {
        fs.unlinkSync(legacyPath);
      }
    } catch (err) {
      console.warn('Local file cleanup warning:', err);
    }

    return NextResponse.json({ success: true, message: 'Audio removed safely.' });
  } catch (error: any) {
    console.error('Audio delete route error:', error);
    return NextResponse.json({ error: error.message || 'Deletion error' }, { status: 500 });
  }
}
