import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  checkRateLimit,
  recordFailedAttempt,
  resetRateLimit,
  getClientIp,
} from '@/lib/security/rate-limiter';
import { getPhoneBridgeEmail } from '@/lib/security/phone-utils';
import {
  isOtpCodeValid,
  consumeOtpNonce,
  OTP_MAX_VERIFY_ATTEMPTS,
  safeUpsertAdminUser,
  safeLogOtp,
} from '@/lib/security/otp-store';
import {
  findDisallowedPrivilegedFields,
  isAuthorizedDeveloperEmail,
} from '@/lib/auth/roles';
import { signSessionExpiryToken, setSessionCookies, DEFAULT_SESSION_DAYS } from '@/lib/auth/persistent-session';

const RESTRICTED_OTP_FIELDS = [
  'role',
  'isDeveloper',
  'isAdmin',
  'is_super_admin',
  'account_status',
  'accountStatus',
  'app_metadata',
  'user_metadata',
  'permissions',
] as const;

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const disallowed = findDisallowedPrivilegedFields(body, RESTRICTED_OTP_FIELDS);
    if (disallowed.length > 0) {
      return NextResponse.json(
        { error: 'Forbidden: Role or privilege fields cannot be set via OTP verification.' },
        { status: 403 }
      );
    }

    const { method, identifier, token, rememberDays = DEFAULT_SESSION_DAYS } = body;

    const cleanToken = token?.toString()?.trim();
    const cleanId = identifier?.trim();
    const ip = getClientIp(request);

    if (!method || !cleanId || !cleanToken) {
      return NextResponse.json(
        { error: 'Registration method, account identifier, and 6-digit OTP are required.' },
        { status: 400 }
      );
    }

    // Anti-Brute-Force Rate Limiting BEFORE code evaluation: 5 attempts per 10 min per IP+id and id
    const rateKey = `otp_verify:${ip}:${cleanId.toLowerCase()}`;
    const idRateKey = `otp_verify:id:${cleanId.toLowerCase()}`;
    const rateCheck = checkRateLimit(rateKey, OTP_MAX_VERIFY_ATTEMPTS, 10 * 60 * 1000);
    const idRateCheck = checkRateLimit(idRateKey, OTP_MAX_VERIFY_ATTEMPTS, 10 * 60 * 1000);

    if (!rateCheck.allowed || !idRateCheck.allowed) {
      const waitSeconds = Math.max(
        rateCheck.retryAfterSeconds || 0,
        idRateCheck.retryAfterSeconds || 0,
        60
      );
      return NextResponse.json(
        {
          error: `Too many invalid attempts. For your security, please wait ${waitSeconds} seconds before trying again.`,
          retryAfterSeconds: waitSeconds,
        },
        { status: 429, headers: { 'Retry-After': String(waitSeconds) } }
      );
    }

    if (cleanToken.length !== 6 || !/^\d{6}$/.test(cleanToken)) {
      recordFailedAttempt(rateKey, OTP_MAX_VERIFY_ATTEMPTS, 10 * 60 * 1000);
      recordFailedAttempt(idRateKey, OTP_MAX_VERIFY_ATTEMPTS, 10 * 60 * 1000);
      return NextResponse.json(
        { error: 'Please enter a valid 6-digit numeric OTP.' },
        { status: 400 }
      );
    }

    const supabaseAdmin = createAdminClient();

    // Determine target bridge or real email
    const targetEmail =
      method === 'email'
        ? cleanId.toLowerCase()
        : getPhoneBridgeEmail(cleanId).toLowerCase();

    // Locate the user in Supabase Auth
    let matchedUser: any = null;

    // Check by listUsers
    const { data: usersList } = await supabaseAdmin.auth.admin.listUsers();
    if (usersList?.users?.length) {
      matchedUser = usersList.users.find(
        (u) =>
          u.email?.toLowerCase() === targetEmail ||
          u.user_metadata?.phone === cleanId ||
          u.phone === cleanId
      );
    }

    // Verify OTP strictly against stored salted HMAC hash & non-expired metadata (constant-time, single-use)
    const expectedOtp = matchedUser?.user_metadata?.otp_code;
    const expectedOtpHash = matchedUser?.user_metadata?.otp_hash as string | undefined;
    const expectedOtpSalt = matchedUser?.user_metadata?.otp_salt as string | undefined;
    const otpExpiry = matchedUser?.user_metadata?.otp_expires_at;
    const otpJti = matchedUser?.user_metadata?.otp_jti as string | undefined;
    const prevAttempts = Number(matchedUser?.user_metadata?.otp_attempts || 0);

    const recordFailure = async () => {
      const r1 = recordFailedAttempt(rateKey, OTP_MAX_VERIFY_ATTEMPTS, 10 * 60 * 1000);
      const r2 = recordFailedAttempt(idRateKey, OTP_MAX_VERIFY_ATTEMPTS, 10 * 60 * 1000);
      if (matchedUser?.id && (expectedOtpHash || expectedOtp)) {
        const nextAttempts = prevAttempts + 1;
        const exhausted = nextAttempts >= OTP_MAX_VERIFY_ATTEMPTS;
        await supabaseAdmin.auth.admin
          .updateUserById(matchedUser.id, {
            user_metadata: {
              ...matchedUser.user_metadata,
              otp_attempts: nextAttempts,
              ...(exhausted
                ? { otp_code: null, otp_hash: null, otp_salt: null, otp_expires_at: null, otp_jti: null }
                : {}),
            },
          })
          .catch(() => {});
      }
      return r1.isBlocked || r2.isBlocked ? Math.max(r1.retryAfterSeconds || 0, r2.retryAfterSeconds || 0, 60) : 0;
    };

    const isCodeMatch = isOtpCodeValid(cleanToken, expectedOtp, expectedOtpHash, expectedOtpSalt);

    if (!matchedUser || !isCodeMatch) {
      const blockedSec = await recordFailure();
      if (blockedSec > 0) {
        return NextResponse.json(
          {
            error: `Too many invalid attempts. Please wait ${blockedSec} seconds before requesting a new OTP.`,
            retryAfterSeconds: blockedSec,
          },
          { status: 429, headers: { 'Retry-After': String(blockedSec) } }
        );
      }
      return NextResponse.json(
        { error: 'Invalid verification code. Please check and try again.' },
        { status: 400 }
      );
    }

    if (!otpExpiry || new Date(otpExpiry).getTime() < Date.now()) {
      await recordFailure();
      return NextResponse.json(
        { error: 'Verification code has expired. Please request a new OTP.' },
        { status: 400 }
      );
    }

    // Single-use & atomic replay defense
    const replayKey = otpJti || `${matchedUser.id}:${cleanToken}:${otpExpiry}`;
    if (!consumeOtpNonce(replayKey)) {
      return NextResponse.json(
        { error: 'Verification code has already been used. Please request a new OTP.' },
        { status: 400 }
      );
    }

    resetRateLimit(rateKey);
    resetRateLimit(idRateKey);

    // Reject suspended accounts
    const { data: adminRecord } = await supabaseAdmin
      .from('admin_users')
      .select('account_status, role')
      .eq('id', matchedUser.id)
      .maybeSingle();

    if (adminRecord?.account_status === 'suspended') {
      return NextResponse.json(
        { error: 'This account has been suspended.' },
        { status: 403 }
      );
    }

    const userId = matchedUser?.id;
    let hashedToken: string | null = null;
    const serverAssignedRole: 'developer' | 'creator' =
      adminRecord?.role === 'developer' && isAuthorizedDeveloperEmail(targetEmail)
        ? 'developer'
        : 'creator';

    if (userId) {
      // Mark confirmed in Supabase Auth
      await supabaseAdmin.auth.admin.updateUserById(userId, {
        email_confirm: true,
        phone_confirm: true,
        user_metadata: {
          ...matchedUser.user_metadata,
          otp_code: null,
          otp_hash: null,
          otp_salt: null,
          otp_expires_at: null,
          otp_jti: null,
          otp_attempts: 0,
          email_verified: true,
          phone_verified: true,
        },
      });

      // Update admin_users safely with server-derived role only
      await safeUpsertAdminUser(supabaseAdmin, {
        id: userId,
        email: targetEmail,
        display_name: matchedUser.user_metadata?.display_name || 'Gift Creator',
        role: serverAssignedRole,
        account_status: 'active',
        registration_method: method,
        phone: method === 'mobile' ? cleanId : undefined,
        email_verified: true,
        phone_verified: true,
        last_active_at: new Date().toISOString(),
      });

      // Audit log in otp_verification_logs
      await safeLogOtp(supabaseAdmin, {
        destination: cleanId,
        destination_type: method,
        action_type: 'signup',
        verified: true,
        attempts_count: 1,
        ip_address: ip,
        expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        verified_at: new Date().toISOString(),
      });

      // Generate a magiclink session token for immediate client authentication
      try {
        const { data: linkData } = await supabaseAdmin.auth.admin.generateLink({
          type: 'magiclink',
          email: targetEmail,
        });
        hashedToken = linkData?.properties?.hashed_token || null;
      } catch (linkErr) {
        console.warn('Session link generation note:', linkErr);
      }
    }

    const validatedDays = rememberDays === 7 ? 7 : 14;
    const response = NextResponse.json({
      success: true,
      message: 'Account successfully verified! Welcome to Dear You.',
      redirect: '/admin?verified=true',
      token_hash: hashedToken,
      userId,
    });

    if (userId) {
      const { token: sessionToken, maxAgeSeconds } = await signSessionExpiryToken(
        userId,
        validatedDays,
        targetEmail,
        serverAssignedRole
      );
      setSessionCookies(response, sessionToken, validatedDays, maxAgeSeconds);
    }

    return response;
  } catch (error: any) {
    console.error('OTP verification API error:', error);
    return NextResponse.json(
      { error: error.message || 'An error occurred during verification.' },
      { status: 500 }
    );
  }
}
