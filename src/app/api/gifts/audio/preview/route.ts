import { NextRequest, NextResponse } from 'next/server';
import { getVerifiedUserFromCookies } from '@/lib/auth/server-auth';
import { verifyAudioStoragePathOwnership } from '@/lib/gifts/access-control';
import { loadCustomAudioBuffer, streamAudioResponse } from '@/lib/audio/audio-storage-server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/gifts/audio/preview?path=gift-audio/...
 * Authenticated creator-only streaming endpoint for isolated custom audio uploads
 * before or during gift editing when served from private server storage.
 */
export async function GET(request: NextRequest) {
  const user = await getVerifiedUserFromCookies();
  if (!user) {
    return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
  }

  const storagePath = request.nextUrl.searchParams.get('path') || '';
  const auth = await verifyAudioStoragePathOwnership(
    storagePath,
    user.id,
    user.role === 'developer'
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const audioBuffer = await loadCustomAudioBuffer(storagePath);
  if (!audioBuffer) {
    return new NextResponse(null, { status: 404, statusText: 'Audio Not Found' });
  }

  const isM4a = storagePath.toLowerCase().endsWith('.m4a');
  return streamAudioResponse(
    request,
    audioBuffer,
    isM4a ? 'audio/mp4' : 'audio/mpeg',
    isM4a ? 'preview.m4a' : 'preview.mp3'
  );
}
