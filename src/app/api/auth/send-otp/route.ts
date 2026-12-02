import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { createAdminClient } from '@/lib/supabase/admin';
import { consumeRateLimit, getClientIp } from '@/lib/security/rate-limiter';
import { verifyCaptchaToken } from '@/lib/security/captcha';
import { isDisposableEmail } from '@/lib/security/disposable-email';
import { isValidE164Phone, getPhoneBridgeEmail } from '@/lib/security/phone-utils';
import { generateOtp, hashOtpCode, safeLogOtp, OTP_TTL_MS } from '@/lib/security/otp-store';
import { dispatchEmailOtp, dispatchSmsOtp } from '@/lib/security/otp-dispatcher';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const { method, identifier, captcha_token } = body;

    const cleanId = identifier?.trim();
    if (!method || !cleanId) {
      return NextResponse.json(
        { error: 'Registration method and account identifier are required.' },
        { status: 400 }
      );
    }

    const ip = getClientIp(request);

    // Optional CAPTCHA check on resends to prevent bot flooding
    if (captcha_token) {
      const captchaResult = await verifyCaptchaToken(captcha_token, ip);
      if (!captchaResult.success) {
        return NextResponse.json(
          { error: captchaResult.error || 'CAPTCHA validation failed.' },
          { status: 400 }
        );
      }
    }

    // Consume rate limiting: 3 OTP requests per 5 min per identifier, 8 per 10 min per IP
    const ipRate = consumeRateLimit(`send_otp:ip:${ip}`, 8, 10 * 60 * 1000);
    const idRate = consumeRateLimit(`resend_otp:${ip}:${cleanId.toLowerCase()}`, 3, 5 * 60 * 1000);
    const globalIdRate = consumeRateLimit(`send_otp:id:${cleanId.toLowerCase()}`, 3, 5 * 60 * 1000);

    if (!ipRate.allowed || !idRate.allowed || !globalIdRate.allowed) {
      const waitSeconds = Math.max(
        ipRate.retryAfterSeconds || 0,
        idRate.retryAfterSeconds || 0,
        globalIdRate.retryAfterSeconds || 0,
        60
      );
      return NextResponse.json(
        {
          error: `Too many OTP requests. Please wait ${waitSeconds} seconds before requesting a new code.`,
        },
        { status: 429, headers: { 'Retry-After': String(waitSeconds) } }
      );
    }

    const supabaseAdmin = createAdminClient();
    const targetEmail =
      method === 'email'
        ? cleanId.toLowerCase()
        : getPhoneBridgeEmail(cleanId).toLowerCase();

    // Check if disposable email
    if (method === 'email') {
      if (!cleanId.includes('@') || isDisposableEmail(cleanId)) {
        return NextResponse.json(
          { error: 'Valid non-disposable email address is required.' },
          { status: 400 }
        );
      }
    } else if (method === 'mobile') {
      if (!isValidE164Phone(cleanId)) {
        return NextResponse.json(
          { error: 'Valid E.164 mobile number is required.' },
          { status: 400 }
        );
      }
    }

    // Find the user
    const { data: usersList } = await supabaseAdmin.auth.admin.listUsers();
    const user = usersList?.users?.find(
      (u) =>
        u.email?.toLowerCase() === targetEmail ||
        u.user_metadata?.phone === cleanId ||
        u.phone === cleanId
    );

    const freshOtp = generateOtp();
    const nowMs = Date.now();
    const otpExpiresAt = new Date(nowMs + OTP_TTL_MS).toISOString();
    const otpJti = crypto.randomUUID();

    if (user) {
      const lastSentAt = user.user_metadata?.otp_sent_at
        ? new Date(user.user_metadata.otp_sent_at).getTime()
        : 0;
      if (lastSentAt && nowMs - lastSentAt < 60 * 1000) {
        const retrySec = Math.ceil((60 * 1000 - (nowMs - lastSentAt)) / 1000);
        return NextResponse.json(
          { error: `Please wait ${retrySec} seconds before requesting another OTP.` },
          { status: 429, headers: { 'Retry-After': String(retrySec) } }
        );
      }

      const { hash: otpHash, salt: otpSalt } = hashOtpCode(freshOtp);
      await supabaseAdmin.auth.admin.updateUserById(user.id, {
        user_metadata: {
          ...user.user_metadata,
          otp_code: null,
          otp_hash: otpHash,
          otp_salt: otpSalt,
          otp_expires_at: otpExpiresAt,
          otp_sent_at: new Date(nowMs).toISOString(),
          otp_jti: otpJti,
          otp_attempts: 0,
        },
      });

      // Audit log
      await safeLogOtp(supabaseAdmin, {
        destination: cleanId,
        destination_type: method,
        action_type: 'signup',
        expires_at: otpExpiresAt,
        ip_address: ip,
      });
    }

    // Dispatch authentic email or SMS OTP
    if (method === 'email') {
      await dispatchEmailOtp(
        cleanId,
        freshOtp,
        user?.user_metadata?.display_name || 'Gift Creator'
      );
    } else if (method === 'mobile') {
      await dispatchSmsOtp(cleanId, freshOtp);
    }

    return NextResponse.json({
      success: true,
      message:
        method === 'email'
          ? 'A fresh verification code has been dispatched to your email.'
          : 'A fresh verification code has been dispatched to your mobile number.',
      cooldown: 60,
    });
  } catch (error: any) {
    console.error('Send OTP API error:', error);
    return NextResponse.json(
      { error: error.message || 'An error occurred while sending OTP.' },
      { status: 500 }
    );
  }
}
