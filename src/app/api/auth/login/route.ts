import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  checkRateLimit,
  recordFailedAttempt,
  resetRateLimit,
  getClientIp,
} from '@/lib/security/rate-limiter';
import {
  signSessionExpiryToken,
  setSessionCookies,
  verifySessionExpiryToken,
  revokeSessionToken,
  DEFAULT_SESSION_DAYS,
  SESSION_COOKIE_NAME,
  SessionDurationDays,
} from '@/lib/auth/persistent-session';
import { verifyDeveloperRole } from '@/lib/auth/roles';

export const dynamic = 'force-dynamic';

const MAX_IP_LOGIN_ATTEMPTS = 10;
const MAX_ACCOUNT_LOGIN_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

/**
 * POST /api/auth/login
 * Server-enforced credential authentication with brute-force lockout, suspension checks,
 * session rotation (`jti`), and HttpOnly persistent session issuance.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const rawEmail = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    const rememberDays: SessionDurationDays = body?.rememberDays === 7 ? 7 : DEFAULT_SESSION_DAYS;
    const singleDay = body?.rememberMe === false;

    if (!rawEmail || !password) {
      return NextResponse.json(
        { error: 'Please enter your email address and password.' },
        { status: 400 }
      );
    }

    const ip = getClientIp(request);
    const ipKey = `login:ip:${ip}`;
    const emailKey = `login:email:${rawEmail}`;

    const ipCheck = checkRateLimit(ipKey, MAX_IP_LOGIN_ATTEMPTS, LOGIN_WINDOW_MS);
    const emailCheck = checkRateLimit(emailKey, MAX_ACCOUNT_LOGIN_ATTEMPTS, LOGIN_WINDOW_MS);

    if (!ipCheck.allowed || !emailCheck.allowed) {
      const waitSeconds = Math.max(
        ipCheck.retryAfterSeconds || 0,
        emailCheck.retryAfterSeconds || 0,
        60
      );
      return NextResponse.json(
        {
          error: `Too many failed sign-in attempts. Please wait ${waitSeconds} seconds before trying again.`,
          retryAfterSeconds: waitSeconds,
        },
        { status: 429, headers: { 'Retry-After': String(waitSeconds) } }
      );
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder.supabase.co';
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'placeholder-anon-key';
    const pendingCookies: Array<{ name: string; value: string; options?: any }> = [];

    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: Array<{ name: string; value: string; options?: any }>) {
          pendingCookies.push(...cookiesToSet);
        },
      },
    });

    const { data, error } = await supabase.auth.signInWithPassword({
      email: rawEmail,
      password,
    });

    if (error || !data?.user?.id) {
      recordFailedAttempt(ipKey, MAX_IP_LOGIN_ATTEMPTS, LOGIN_WINDOW_MS);
      const acctFailed = recordFailedAttempt(emailKey, MAX_ACCOUNT_LOGIN_ATTEMPTS, LOGIN_WINDOW_MS);

      const lowerMsg = (error?.message || '').toLowerCase();
      if (lowerMsg.includes('confirm') || lowerMsg.includes('not confirmed')) {
        return NextResponse.json(
          {
            error:
              'Please verify your email address before signing in. Check your inbox for the confirmation link.',
          },
          { status: 403 }
        );
      }

      if (acctFailed.isBlocked) {
        return NextResponse.json(
          {
            error: `Too many failed sign-in attempts. Please wait ${acctFailed.retryAfterSeconds || 60} seconds before trying again.`,
            retryAfterSeconds: acctFailed.retryAfterSeconds || 60,
          },
          { status: 429, headers: { 'Retry-After': String(acctFailed.retryAfterSeconds || 60) } }
        );
      }

      return NextResponse.json(
        { error: 'Invalid email address or password. Please check your credentials.' },
        { status: 401 }
      );
    }

    // Clear failed login counters upon valid credential verification
    resetRateLimit(ipKey);
    resetRateLimit(emailKey);

    const userId = data.user.id;
    const verifiedEmail = (data.user.email || rawEmail).toLowerCase().trim();

    // Enforce account suspension check in admin_users before issuing session cookies
    try {
      const supabaseAdmin = createAdminClient();
      const { data: adminRecord } = await supabaseAdmin
        .from('admin_users')
        .select('account_status')
        .eq('id', userId)
        .maybeSingle();

      if (adminRecord?.account_status === 'suspended') {
        await supabase.auth.signOut().catch(() => {});
        return NextResponse.json(
          { error: 'This account has been suspended. Please contact platform support.' },
          { status: 403 }
        );
      }
    } catch {}

    // Revoke any prior session cookie JTI upon fresh login (session fixation / replay protection)
    const oldSessionCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
    if (oldSessionCookie) {
      const prevInfo = await verifySessionExpiryToken(oldSessionCookie);
      if (prevInfo.jti) {
        revokeSessionToken(prevInfo.jti, prevInfo.expiresAt);
      }
    }

    const devCheck = await verifyDeveloperRole({ userId, email: verifiedEmail });
    const verifiedRole: 'developer' | 'creator' = devCheck.isDeveloper ? 'developer' : 'creator';

    const effectiveDays = singleDay ? 1 : rememberDays;
    const { token, expiresAt, maxAgeSeconds } = await signSessionExpiryToken(
      userId,
      rememberDays,
      verifiedEmail,
      verifiedRole
    );

    const effectiveMaxAge = singleDay ? 24 * 60 * 60 : maxAgeSeconds;
    const response = NextResponse.json({
      success: true,
      userId,
      email: verifiedEmail,
      role: verifiedRole,
      isDeveloper: devCheck.isDeveloper,
      rememberDays: effectiveDays,
      expiresAt: new Date(expiresAt).toISOString(),
      redirect: devCheck.isDeveloper ? '/developer' : '/admin',
    });

    pendingCookies.forEach(({ name, value, options }) => {
      response.cookies.set(name, value, {
        ...options,
        maxAge: effectiveMaxAge,
      });
    });

    setSessionCookies(response, token, rememberDays, effectiveMaxAge);

    return response;
  } catch (err: any) {
    console.error('Login API error:', err);
    return NextResponse.json(
      { error: 'An unexpected error occurred during sign in. Please try again.' },
      { status: 500 }
    );
  }
}
