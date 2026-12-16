import { NextRequest, NextResponse } from 'next/server';
import { resolveAuthenticatedUserFromRequest } from '@/lib/auth/roles';
import { isSafeCustomPhotoPath } from '@/lib/security/path-and-url';
import {
  loadPrivatePhotoBuffer,
  verifyPhotoStoragePathOwnership,
} from '@/lib/photos/photo-storage-server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/gifts/photo/preview?path=gift-photos/...
 * Streams creator-owned draft or gift photographs securely inside the Gift Builder.
 */
export async function GET(request: NextRequest) {
  try {
    const authUser = await resolveAuthenticatedUserFromRequest(request);
    if (!authUser.authenticated || !authUser.userId || authUser.suspended) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }

    const storagePath = request.nextUrl.searchParams.get('path');
    if (!storagePath || !isSafeCustomPhotoPath(storagePath)) {
      return NextResponse.json({ error: 'Invalid photo storage path.' }, { status: 400 });
    }

    const ownership = await verifyPhotoStoragePathOwnership(
      storagePath,
      authUser.userId,
      authUser.isDeveloper
    );
    if (!ownership.ok) {
      return NextResponse.json({ error: ownership.error }, { status: ownership.status });
    }

    const loaded = await loadPrivatePhotoBuffer(storagePath);
    if (!loaded) {
      return NextResponse.json({ error: 'Photograph not found in storage.' }, { status: 404 });
    }

    return new NextResponse(new Uint8Array(loaded.buffer), {
      status: 200,
      headers: {
        'Content-Type': loaded.mimeType,
        'Content-Length': String(loaded.buffer.length),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=3600',
      },
    });
  } catch (err: any) {
    console.error('Photo preview error:', err);
    return NextResponse.json({ error: 'Failed to load photograph.' }, { status: 500 });
  }
}
