import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  signSessionExpiryToken,
  verifySessionExpiryToken,
  revokeSessionToken,
  setSessionCookies,
  clearSessionCookies,
  DEFAULT_SESSION_DAYS,
  SESSION_COOKIE_NAME,
  SessionDurationDays,
} from '@/lib/auth/persistent-session';
import { consumeRateLimit, getClientIp } from '@/lib/security/rate-limiter';
import {
  isAuthorizedDeveloperEmail,
  resolveAuthenticatedUserFromRequest,
  revokeGlobalSessionForRequest,
  verifyDeveloperRole,
} from '@/lib/auth/roles';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/session
 * Establishes or refreshes persistent session cookies with chosen duration (7 or 14 days).
 * Deny-by-default: Requires a server-verified authenticated user session (Supabase SSR cookie,
 * Bearer token, or valid existing persistent session). Never trusts client-supplied userId/email/role.
 */
export async function POST(request: NextRequest) {
  try {
    const ip = getClientIp(request);
    const rate = consumeRateLimit(`sess_mint:${ip}`, 20, 5 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Too many session requests. Please wait ${rate.retryAfterSeconds} seconds.` },
        { status: 429 }
      );
    }

    const authUser = await resolveAuthenticatedUserFromRequest(request);
    if (authUser.suspended) {
      return NextResponse.json(
        { error: 'Account suspended. Contact platform support.' },
        { status: 403 }
      );
    }

    if (!authUser.authenticated || !authUser.userId) {
      return NextResponse.json(
        { error: 'Unauthorized: Valid authentication session required to establish session.' },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const { rememberDays = DEFAULT_SESSION_DAYS } = body;
    const validatedDays: SessionDurationDays = rememberDays === 7 ? 7 : 14;

    const verifiedUserId = authUser.userId;
    const verifiedEmail = authUser.email;
    const verifiedRole = authUser.isDeveloper ? 'developer' : 'creator';

    // Rotate prior session cookie JTI to prevent session fixation / old token replay
    const oldSessionCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
    if (oldSessionCookie) {
      const prev = await verifySessionExpiryToken(oldSessionCookie);
      if (prev.jti) {
        revokeSessionToken(prev.jti, prev.expiresAt);
      }
    }

    const { token, expiresAt, maxAgeSeconds } = await signSessionExpiryToken(
      verifiedUserId,
      validatedDays,
      verifiedEmail,
      verifiedRole
    );

    const response = NextResponse.json({
      success: true,
      userId: verifiedUserId,
      email: verifiedEmail,
      role: verifiedRole,
      isDeveloper: authUser.isDeveloper,
      rememberDays: validatedDays,
      expiresAt: new Date(expiresAt).toISOString(),
      message: `Persistent session established for ${validatedDays} days.`,
    });

    setSessionCookies(response, token, validatedDays, maxAgeSeconds);

    return response;
  } catch (error: any) {
    console.error('Session establishment error:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to establish persistent session.' },
      { status: 500 }
    );
  }
}

/**
 * GET /api/auth/session
 * Checks current session state, remaining lifetime, and expiration status.
 */
export async function GET(request: NextRequest) {
  try {
    const sessionCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;

    // 1. If persistent session cookie is present, verify it
    if (sessionCookie) {
      const check = await verifySessionExpiryToken(sessionCookie);

      if (check.valid && check.userId) {
        const msRemaining = (check.expiresAt || 0) - Date.now();
        const daysRemaining = Math.max(0, Math.round((msRemaining / (24 * 60 * 60 * 1000)) * 10) / 10);

        let displayName: string | null = null;
        let resolvedEmail = check.email;
        let isSuspended = false;
        try {
          const supabaseAdmin = createAdminClient();
          const { data: userRec } = await supabaseAdmin
            .from('admin_users')
            .select('display_name, email, account_status')
            .eq('id', check.userId)
            .maybeSingle();
          if (userRec?.account_status === 'suspended') {
            isSuspended = true;
          }
          if (userRec?.display_name) {
            displayName = userRec.display_name;
          }
          if (!resolvedEmail && userRec?.email) {
            resolvedEmail = userRec.email;
          }
        } catch {}

        if (isSuspended) {
          return NextResponse.json({ authenticated: false, suspended: true }, { status: 200 });
        }

        const devCheck = await verifyDeveloperRole({
          userId: check.userId,
          email: resolvedEmail,
        });

        return NextResponse.json({
          authenticated: true,
          userId: check.userId,
          email: resolvedEmail,
          displayName,
          role: devCheck.isDeveloper ? 'developer' : 'creator',
          rememberDays: check.days,
          expiresAt: new Date(check.expiresAt || 0).toISOString(),
          daysRemaining,
          isDeveloper: devCheck.isDeveloper,
        });
      }
    }

    // 2. Fallback: Check active Supabase SSR session cookies via createServerClient
    try {
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder.supabase.co';
      const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'placeholder-anon-key';

      const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
        },
      });

      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (user?.id) {
        const email = (user.email || '').toLowerCase().trim();
        let displayName: string | null =
          user.user_metadata?.display_name ||
          user.user_metadata?.full_name ||
          null;
        let isSuspended = false;

        try {
          const supabaseAdmin = createAdminClient();
          const { data: userRec } = await supabaseAdmin
            .from('admin_users')
            .select('display_name, account_status')
            .eq('id', user.id)
            .maybeSingle();
          if (userRec?.account_status === 'suspended') {
            isSuspended = true;
          }
          if (userRec?.display_name) {
            displayName = userRec.display_name;
          }
        } catch {}

        if (isSuspended) {
          return NextResponse.json({ authenticated: false, suspended: true }, { status: 200 });
        }

        const devCheck = await verifyDeveloperRole({ userId: user.id, email });

        return NextResponse.json({
          authenticated: true,
          userId: user.id,
          email,
          displayName,
          role: devCheck.isDeveloper ? 'developer' : 'creator',
          rememberDays: 14,
          daysRemaining: 14,
          isDeveloper: devCheck.isDeveloper,
        });
      }
    } catch (ssrErr) {
      // Non-blocking fallback
    }

    return NextResponse.json({ authenticated: false }, { status: 200 });
  } catch {
    return NextResponse.json({ authenticated: false }, { status: 200 });
  }
}

/**
 * DELETE /api/auth/session (Logout)
 * Clears session cookies and invalidates Supabase sessions.
 */
export async function DELETE(request: NextRequest) {
  try {
    const globalLogout = request.nextUrl.searchParams.get('global') === 'true';

    const response = NextResponse.json({
      success: true,
      message: globalLogout
        ? 'Logged out from all devices successfully.'
        : 'Logged out successfully.',
    });

    // Always revoke current token JTI; revoke all devices/Supabase sessions when globalLogout is true
    await revokeGlobalSessionForRequest(request, globalLogout);

    clearSessionCookies(response);

    return response;
  } catch (error: any) {
    return NextResponse.json({ error: error.message || 'Logout failed.' }, { status: 500 });
  }
}
