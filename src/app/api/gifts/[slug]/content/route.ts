import { NextRequest, NextResponse } from 'next/server';
import { verifyRecipientToken, getRecipientCookieName } from '@/lib/auth/recipient-session';
import { isAuthorizedPreviewUser } from '@/lib/auth/roles';
import { checkGiftExpiry } from '@/lib/expiry';
import { MOCK_GIFTS } from '@/lib/mock-data';
import { createAdminClient } from '@/lib/supabase/admin';
import { unpackDatabaseGift } from '@/lib/gifts/access-control';
import { isCreatorSuspended } from '@/lib/gifts/creator-status';
import { evaluateRecipientGiftAccess } from '@/lib/gifts/recipient-access';

export async function GET(
  request: NextRequest,
  { params }: { params: { slug: string } }
) {
  try {
    const { slug } = params;
    let gift = null;

    try {
      const supabaseAdmin = createAdminClient();
      const { data: dbGift } = await supabaseAdmin
        .from('gifts')
        .select('*')
        .eq('slug', slug)
        .maybeSingle();

      if (dbGift) {
        gift = unpackDatabaseGift(dbGift);
        MOCK_GIFTS[slug] = gift;
      }
    } catch (dbErr) {
      console.warn('Content gift db lookup note:', dbErr);
    }

    if (!gift) {
      gift = MOCK_GIFTS[slug];
    }

    if (!gift) {
      return NextResponse.json({ error: 'Gift not found' }, { status: 404 });
    }

    // 1. Evaluate deletion, moderation, creator suspension, and explicit draft/archived/published state
    const creatorSuspended = await isCreatorSuspended(gift.owner_id);
    const accessEval = evaluateRecipientGiftAccess(gift, creatorSuspended);

    if (!accessEval.allowed) {
      if (accessEval.httpStatus === 404) {
        return NextResponse.json({ error: 'Gift not found' }, { status: 404 });
      }
      return NextResponse.json(
        {
          isUnavailable: true,
          unavailableReason: accessEval.reason,
          heading: accessEval.heading,
          message: accessEval.message,
          selected_theme: gift.selected_theme,
          theme_config: gift.theme_config,
        },
        { status: accessEval.httpStatus }
      );
    }

    // 3. Check Expiry
    const expiry = checkGiftExpiry(gift.expiry_enabled, gift.expires_at, gift.expiry_timezone);
    if (expiry.isExpired) {
      // Never serve sensitive content after expiry! Only return closure data.
      return NextResponse.json(
        {
          isExpired: true,
          recipient_name: gift.recipient_name,
          selected_theme: gift.selected_theme,
          theme_config: gift.theme_config,
          expiry_heading: gift.expiry_heading,
          expiry_message: gift.expiry_message,
        },
        { status: 410 }
      );
    }

    // 4. Check Recipient Session Cookie with Password Version Revalidation
    const cookieName = getRecipientCookieName(slug);
    const token = request.cookies.get(cookieName)?.value;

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

    // Check query for preview if authorized (Creator/Developer ownership verification)
    const wantsPreview = request.nextUrl.searchParams.get('preview') === 'true';
    let isAuthorizedPreview = false;
    if (wantsPreview) {
      const authPreview = await isAuthorizedPreviewUser(request, gift.owner_id);
      isAuthorizedPreview = authPreview.isAuthorized;
    }

    const isDemo = gift.is_demo === true || slug === 'demo' || slug === 'demo-gift';
    const configuredHint = isDemo
      ? 'special'
      : typeof gift.password_hint === 'string' && gift.password_hint.trim().length > 0
      ? gift.password_hint.trim()
      : undefined;

    if (!hasAccess && !isAuthorizedPreview && !isDemo) {
      const response = NextResponse.json(
        {
          error: isPasswordRevoked
            ? 'The card password has been updated. Please enter the new password to continue.'
            : 'Unauthorized: Gift is password protected',
          requiresPassword: true,
          passwordRevoked: isPasswordRevoked,
          isDemo,
          hint: configuredHint,
        },
        { status: 401 }
      );

      // Invalidate existing stale cookie immediately
      if (isPasswordRevoked) {
        response.cookies.set(cookieName, '', { path: '/', maxAge: 0 });
      }

      return response;
    }

    // Strip password hash from public delivery; return configured hint only if set
    const { password_hash, ...safeGiftData } = gift;
    safeGiftData.password_hint = configuredHint;

    return NextResponse.json({
      success: true,
      gift: {
        ...safeGiftData,
        is_demo: isDemo,
        password_version: gift.password_version || 1,
      },
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
