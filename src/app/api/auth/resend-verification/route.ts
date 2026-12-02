import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { consumeRateLimit, getClientIp } from '@/lib/security/rate-limiter';
import { getAuthCallbackUrl } from '@/lib/config/app-url';
import { isDisposableEmail } from '@/lib/security/disposable-email';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const email = body?.email?.trim()?.toLowerCase();

    if (!email || !email.includes('@')) {
      return NextResponse.json(
        { error: 'A valid email address is required.' },
        { status: 400 }
      );
    }

    if (isDisposableEmail(email)) {
      return NextResponse.json(
        { error: 'Disposable or temporary email addresses cannot be used.' },
        { status: 400 }
      );
    }

    // Rate limiting: 3 resend requests per 5 minutes (consumed per call)
    const ip = getClientIp(request);
    const rateLimitKey = `resend:${ip}:${email}`;
    const emailLimitKey = `resend:email:${email}`;
    const ipRate = consumeRateLimit(rateLimitKey, 3, 5 * 60 * 1000);
    const emailRate = consumeRateLimit(emailLimitKey, 3, 5 * 60 * 1000);

    if (!ipRate.allowed || !emailRate.allowed) {
      const waitSeconds = Math.max(ipRate.retryAfterSeconds || 0, emailRate.retryAfterSeconds || 0, 60);
      return NextResponse.json(
        {
          error: `Too many resend attempts. Please wait ${waitSeconds} seconds before requesting another email.`,
        },
        { status: 429, headers: { 'Retry-After': String(waitSeconds) } }
      );
    }

    try {
      const supabaseAdmin = createAdminClient();
      await supabaseAdmin.auth.resend({
        type: 'signup',
        email,
        options: {
          emailRedirectTo: getAuthCallbackUrl(request),
        },
      });
    } catch (supaErr) {
      console.warn('Supabase resend attempt note:', supaErr);
    }

    return NextResponse.json({
      success: true,
      message: 'If an account exists with this email, a verification link has been sent.',
    });
  } catch (error) {
    console.error('Resend verification error:', error);
    return NextResponse.json(
      { error: 'An unexpected internal error occurred.' },
      { status: 500 }
    );
  }
}
