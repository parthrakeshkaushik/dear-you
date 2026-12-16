import { NextRequest, NextResponse } from 'next/server';
import {
  verifyRecipientToken,
  createRecipientToken,
  getRecipientCookieName,
  getRecipientSessionTtlSeconds,
} from '@/lib/auth/recipient-session';
import { unpackDatabaseGift } from '@/lib/gifts/access-control';
import { isCreatorSuspended } from '@/lib/gifts/creator-status';
import { evaluateRecipientGiftAccess } from '@/lib/gifts/recipient-access';
import { checkGiftExpiry } from '@/lib/expiry';
import { createAdminClient } from '@/lib/supabase/admin';
import { MOCK_GIFTS } from '@/lib/mock-data';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function jsonNoStore(body: Record<string, any>, status: number = 200) {
  const res = NextResponse.json(body, { status });
  res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  return res;
}

/**
 * GET /api/gifts/[slug]/session-check
 * Lightweight heartbeat check called periodically (or upon navigating sections)
 * by open recipient tabs to immediately detect card password changes or access revocation.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { slug: string } }
) {
  try {
    const { slug } = params;

    // Fast-path: builder preview or draft placeholders never require recipient access sessions
    if (slug === 'builder-preview' || slug === 'surprise') {
      return NextResponse.json({ valid: true });
    }

    let gift = null;
    try {
      const supabaseAdmin = createAdminClient();
      const { data: dbGift } = await supabaseAdmin
        .from('gifts')
        .select('id, owner_id, slug, status, published_at, moderation_status, deleted_at, expiry_enabled, expires_at, expiry_timezone, password_version, theme_config')
        .eq('slug', slug)
        .maybeSingle();

      if (dbGift) {
        gift = unpackDatabaseGift(dbGift);
      }
    } catch {}

    if (!gift) {
      gift = MOCK_GIFTS[slug];
    }

    const creatorSuspended = gift ? await isCreatorSuspended(gift.owner_id) : false;
    const accessEval = evaluateRecipientGiftAccess(gift, creatorSuspended);

    if (!accessEval.allowed) {
      if (accessEval.httpStatus === 404) {
        return jsonNoStore({ error: 'Gift not found' }, 404);
      }
      return jsonNoStore(
        {
          valid: false,
          isUnavailable: true,
          unavailableReason: accessEval.reason,
          error: accessEval.message,
        },
        accessEval.httpStatus
      );
    }

    if (gift) {
      const expiry = checkGiftExpiry(
        gift.expiry_enabled,
        gift.expires_at,
        gift.expiry_timezone
      );
      if (expiry.isExpired) {
        return jsonNoStore(
          { valid: false, isExpired: true, error: 'This gift has expired.' },
          410
        );
      }
    }

    const cookieName = getRecipientCookieName(slug);
    const token = request.cookies.get(cookieName)?.value;

    if (!token) {
      return jsonNoStore(
        {
          valid: false,
          requiresPassword: true,
          message: 'Access session expired or not found.',
        },
        401
      );
    }

    const authCheck = await verifyRecipientToken(
      token,
      gift.id,
      gift.password_version || 1,
      slug
    );

    if (!authCheck.valid) {
      const response = jsonNoStore(
        {
          valid: false,
          requiresPassword: true,
          passwordRevoked: !!authCheck.passwordRevoked,
          message: authCheck.passwordRevoked
            ? 'The card password has been updated. Please enter the new password to continue.'
            : 'Your viewing session has expired. Please enter the password again to continue.',
        },
        401
      );

      // Invalidate existing cookie on the browser
      response.cookies.set(cookieName, '', {
        path: '/',
        maxAge: 0,
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
      });
      return response;
    }

    const response = jsonNoStore({
      valid: true,
      passwordVersion: gift.password_version || 1,
    });

    // Bounded sliding session renewal on genuine recipient activity
    if (authCheck.shouldRefresh) {
      try {
        const refreshedToken = await createRecipientToken(
          gift.id,
          gift.slug,
          gift.password_version || 1,
          authCheck.authTime
        );
        response.cookies.set(cookieName, refreshedToken, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          path: '/',
          maxAge: getRecipientSessionTtlSeconds(),
        });
      } catch {}
    }

    return response;
  } catch (error: any) {
    return jsonNoStore({ error: error.message }, 500);
  }
}
