import { NextRequest, NextResponse } from 'next/server';
import { getGiftWithChildCollections } from '@/lib/gifts/fetch-gift';
import { findGiftBySlugOrId } from '@/lib/gifts/access-control';
import { isCreatorSuspended } from '@/lib/gifts/creator-status';
import { evaluateRecipientGiftAccess } from '@/lib/gifts/recipient-access';
import { checkGiftExpiry } from '@/lib/expiry';
import { getRecipientCookieName, verifyRecipientToken } from '@/lib/auth/recipient-session';
import { isAuthorizedPreviewUser } from '@/lib/auth/roles';
import { isSafeCustomPhotoPath, isValidUuid } from '@/lib/security/path-and-url';
import {
  loadPrivatePhotoBuffer,
  verifyPhotoReferencedByGift,
} from '@/lib/photos/photo-storage-server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/gifts/[slug]/photo?path=gift-photos/...
 * Streams a gift photograph from the private `gifts` Supabase Storage bucket
 * to authorized recipients (who hold a valid gift session cookie) or authorized
 * creator/developer preview sessions. Works consistently on mobile, desktop,
 * incognito, and across page refreshes without relying on short-lived client URLs.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { slug: string } }
) {
  try {
    const identifier = params.slug;
    const storagePath = request.nextUrl.searchParams.get('path');

    if (!storagePath || !isSafeCustomPhotoPath(storagePath)) {
      return NextResponse.json({ error: 'Invalid photograph path.' }, { status: 400 });
    }

    const gift = isValidUuid(identifier)
      ? await findGiftBySlugOrId(identifier)
      : await getGiftWithChildCollections(identifier);

    if (!gift) {
      return NextResponse.json({ error: 'Gift not found.' }, { status: 404 });
    }

    // Check authorization: allow either the authenticated gift owner / developer
    // (supports Creator Direct Preview & Builder Live Preview seamlessly) OR a valid recipient session
    const authPreview = await isAuthorizedPreviewUser(request, gift.owner_id);
    const isAuthorizedPreview = authPreview.isAuthorized;

    if (!isAuthorizedPreview) {
      const suspended = await isCreatorSuspended(gift.owner_id);
      const accessEval = evaluateRecipientGiftAccess(gift, suspended);
      if (!accessEval.allowed) {
        return NextResponse.json(
          { error: accessEval.httpStatus === 404 ? 'Gift not found.' : accessEval.message },
          { status: accessEval.httpStatus }
        );
      }

      const expiry = checkGiftExpiry(
        gift.expiry_enabled,
        gift.expires_at,
        gift.expiry_timezone
      );
      if (expiry.isExpired) {
        return NextResponse.json({ error: 'Gift has expired.' }, { status: 410 });
      }

      const isDemo = gift.is_demo === true || gift.slug === 'demo' || gift.slug === 'demo-gift';
      if (gift.password_hash && !isDemo) {
        // Accept session cookie keyed either by the gift's canonical slug or route param
        const slugToken = request.cookies.get(getRecipientCookieName(gift.slug))?.value;
        const altToken =
          identifier !== gift.slug
            ? request.cookies.get(getRecipientCookieName(identifier))?.value
            : undefined;
        const token = slugToken || altToken;

        let hasAccess = false;
        if (token) {
          const authCheck = await verifyRecipientToken(
            token,
            gift.id,
            gift.password_version || 1,
            gift.slug
          );
          hasAccess = authCheck.valid;
        }

        if (!hasAccess) {
          return NextResponse.json(
            { error: 'Unauthorized: Please unlock the gift to view its photographs.' },
            { status: 401 }
          );
        }
      }
    }

    // Object-level anti-IDOR verification: the requested path must belong to this gift
    if (!verifyPhotoReferencedByGift(gift, storagePath)) {
      return NextResponse.json(
        { error: 'Forbidden: Photograph does not belong to this gift.' },
        { status: 403 }
      );
    }

    const loaded = await loadPrivatePhotoBuffer(storagePath);
    if (!loaded) {
      console.error(
        `[PhotoDeliveryError] Private photograph object missing in storage: giftId=${gift.id} slug=${gift.slug} path=${storagePath}`
      );
      return NextResponse.json(
        { error: 'Photograph could not be retrieved from storage.' },
        { status: 404 }
      );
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
    console.error('Gift photo stream error:', err);
    return NextResponse.json(
      { error: 'Unable to load photograph.' },
      { status: 500 }
    );
  }
}
