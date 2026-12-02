import { NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  verifySessionExpiryToken,
  revokeSessionToken,
  revokeAllUserSessions,
  SESSION_COOKIE_NAME,
} from '@/lib/auth/persistent-session';
import { isValidUuid } from '@/lib/security/uuid.mjs';
import { findDisallowedPrivilegedFields } from '@/lib/security/privileged-fields.mjs';

export { findDisallowedPrivilegedFields };

export const AUTHORIZED_DEVELOPER_EMAILS = [
  'kaushikparth363@gmail.com',
  'kaushikparth353@gmail.com',
] as const;

function getDeveloperEmailAllowlist(): string[] {
  const envEmails = (process.env.DEVELOPER_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const combined = new Set<string>([
    ...AUTHORIZED_DEVELOPER_EMAILS.map((e) => e.toLowerCase()),
    ...envEmails,
  ]);
  return Array.from(combined);
}

export interface AuthenticatedRequestUser {
  authenticated: boolean;
  suspended?: boolean;
  userId?: string;
  email?: string;
  role?: 'developer' | 'creator';
  isDeveloper: boolean;
}

/**
 * Checks if a given email is one of the designated platform developer accounts
 */
export function isAuthorizedDeveloperEmail(email?: string | null): boolean {
  if (!email) return false;
  const clean = email.trim().toLowerCase();
  return getDeveloperEmailAllowlist().includes(clean);
}

/**
 * Unified, deny-by-default server-side user authenticator for API routes.
 * Validates persistent session tokens, Supabase SSR cookies (with chunking),
 * and Bearer tokens, enforces active (non-suspended) account status, and verifies
 * developer privileges strictly on the server.
 */
export async function resolveAuthenticatedUserFromRequest(
  request: NextRequest
): Promise<AuthenticatedRequestUser> {
  let candidateUserId: string | null = null;
  let candidateEmail: string | null = null;

  // 1. Check custom persistent session cookie
  const sessionCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (sessionCookie) {
    try {
      const sessionCheck = await verifySessionExpiryToken(sessionCookie);
      if (sessionCheck.valid && sessionCheck.userId) {
        candidateUserId = sessionCheck.userId;
        candidateEmail = sessionCheck.email || null;
      }
    } catch {}
  }

  // 2. Check Supabase SSR session cookies via createServerClient
  if (!candidateUserId || !candidateEmail) {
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
        candidateUserId = candidateUserId || user.id;
        candidateEmail = candidateEmail || user.email || null;
      }
    } catch {
      // Non-blocking fallback
    }
  }

  // 3. Check Supabase auth header or bearer token
  const authHeader = request.headers.get('authorization');
  if (authHeader?.startsWith('Bearer ') && (!candidateUserId || !candidateEmail)) {
    const authHeaderToken = authHeader.replace('Bearer ', '').trim();
    if (authHeaderToken) {
      try {
        const supabaseAdmin = createAdminClient();
        const { data: authUser } = await supabaseAdmin.auth.getUser(authHeaderToken);
        if (authUser?.user?.id) {
          candidateUserId = candidateUserId || authUser.user.id;
          candidateEmail = candidateEmail || authUser.user.email || null;
        }
      } catch {}
    }
  }

  if (!candidateUserId) {
    return { authenticated: false, isDeveloper: false };
  }

  // 4. Enforce account suspension check against admin_users
  if (isValidUuid(candidateUserId)) {
    try {
      const supabaseAdmin = createAdminClient();
      const { data: dbUser } = await supabaseAdmin
        .from('admin_users')
        .select('email, account_status')
        .eq('id', candidateUserId)
        .maybeSingle();

      if (dbUser) {
        if (dbUser.account_status === 'suspended') {
          return {
            authenticated: false,
            suspended: true,
            userId: candidateUserId,
            email: dbUser.email || candidateEmail || undefined,
            isDeveloper: false,
          };
        }
        if (!candidateEmail && dbUser.email) {
          candidateEmail = dbUser.email;
        }
      }
    } catch {}
  }

  // 5. Verify developer role strictly server-side
  const devCheck = await verifyDeveloperRole({
    userId: candidateUserId,
    email: candidateEmail || undefined,
  });

  const resolvedEmail = (devCheck.email || candidateEmail || '').toLowerCase().trim() || undefined;
  const resolvedId = devCheck.userId || candidateUserId;

  return {
    authenticated: true,
    suspended: false,
    userId: resolvedId,
    email: resolvedEmail,
    role: devCheck.isDeveloper ? 'developer' : 'creator',
    isDeveloper: devCheck.isDeveloper,
  };
}

/**
 * Extracts and verifies the authenticated developer from the incoming request.
 * Deny-by-default: returns `{ isDeveloper: false }` for unauthenticated, suspended, or creator users.
 */
export async function getAuthenticatedDeveloper(
  request: NextRequest
): Promise<{ isDeveloper: boolean; userId?: string; email?: string }> {
  const user = await resolveAuthenticatedUserFromRequest(request);
  if (!user.authenticated || user.suspended || !user.isDeveloper) {
    return { isDeveloper: false };
  }

  return {
    isDeveloper: true,
    userId: user.userId,
    email: user.email,
  };
}

/**
 * Verifies developer authorization on the server using strict database role & allowlist enforcement.
 */
export async function verifyDeveloperRole(
  identifier: { userId?: string; email?: string }
): Promise<{
  isDeveloper: boolean;
  email?: string;
  userId?: string;
  role?: string;
}> {
  const { userId, email } = identifier;
  const cleanEmail = email?.trim().toLowerCase();
  const isDesignatedEmail = cleanEmail ? isAuthorizedDeveloperEmail(cleanEmail) : false;

  let explicitlyDeniedByDatabase = false;

  try {
    const supabaseAdmin = createAdminClient();

    // 1. If we have a valid UUID userId, query admin_users and auth.users
    if (userId && isValidUuid(userId)) {
      const { data: adminRecord, error: dbErr } = await supabaseAdmin
        .from('admin_users')
        .select('id, email, role, account_status')
        .eq('id', userId)
        .maybeSingle();

      if (!dbErr && adminRecord) {
        const isDevRole = adminRecord.role === 'developer' && adminRecord.account_status === 'active';
        const emailMatches = isAuthorizedDeveloperEmail(adminRecord.email);

        if (isDevRole && emailMatches) {
          return {
            isDeveloper: true,
            email: adminRecord.email,
            userId: adminRecord.id,
            role: adminRecord.role,
          };
        }

        // Explicitly denied (e.g. suspended or non-developer role in database)
        explicitlyDeniedByDatabase = true;
        return { isDeveloper: false };
      }

      // 2. Also inspect auth.users record
      const { data: authUser, error: authErr } = await supabaseAdmin.auth.admin.getUserById(userId);
      if (!authErr && authUser?.user) {
        const authEmail = authUser.user.email?.toLowerCase();
        const isConfirmed = Boolean(authUser.user.email_confirmed_at);
        const authRole = authUser.user.app_metadata?.role;
        if (
          isConfirmed &&
          isAuthorizedDeveloperEmail(authEmail) &&
          (authRole === 'developer' || authUser.user.app_metadata?.is_super_admin || isDesignatedEmail)
        ) {
          return {
            isDeveloper: true,
            email: authEmail,
            userId: authUser.user.id,
            role: 'developer',
          };
        }
        return { isDeveloper: false };
      }
    }

    // 3. Query admin_users by email if email matches developer allowlist
    if (!explicitlyDeniedByDatabase && cleanEmail && isDesignatedEmail) {
      const { data: adminRecord, error: emailErr } = await supabaseAdmin
        .from('admin_users')
        .select('id, email, role, account_status')
        .eq('email', cleanEmail)
        .maybeSingle();

      if (!emailErr && adminRecord) {
        if (adminRecord.role === 'developer' && adminRecord.account_status === 'active') {
          return {
            isDeveloper: true,
            email: adminRecord.email,
            userId: adminRecord.id,
            role: adminRecord.role,
          };
        }
        return { isDeveloper: false };
      }
    }
  } catch (err) {
    console.warn('Developer role verification fallback:', err);
  }

  // Only allow designated email fallback if caller has a verified userId, DB did not deny, and outside production
  if (!explicitlyDeniedByDatabase && isDesignatedEmail && userId && process.env.NODE_ENV !== 'production') {
    return {
      isDeveloper: true,
      email: cleanEmail,
      userId,
      role: 'developer',
    };
  }

  return { isDeveloper: false };
}

/**
 * Sanitizes and logs administrative actions to developer_audit_logs
 */
export async function logDeveloperAction(params: {
  developerId?: string;
  developerEmail: string;
  actionType: string;
  targetUserId?: string;
  targetGiftId?: string;
  details?: Record<string, any>;
  ipAddress?: string;
  actionResult?: 'success' | 'failure';
}) {
  try {
    const supabaseAdmin = createAdminClient();

    // Strip sensitive fields
    const sanitizedDetails = { ...(params.details || {}) };
    delete sanitizedDetails.password;
    delete sanitizedDetails.password_hash;
    delete sanitizedDetails.otp;
    delete sanitizedDetails.token;
    delete sanitizedDetails.secret;

    await supabaseAdmin.from('developer_audit_logs').insert({
      developer_id: params.developerId || null,
      developer_email: params.developerEmail,
      action_type: params.actionType,
      target_user_id: params.targetUserId || null,
      target_gift_id: params.targetGiftId || null,
      details: sanitizedDetails,
      ip_address: params.ipAddress || null,
      action_result: params.actionResult || 'success',
    });
  } catch (err) {
    console.warn('Could not persist developer audit log:', err);
  }
}

/**
 * Verifies if an incoming request is from the authenticated active owner of the gift
 * or an authorized active platform developer. Used to safely authorize
 * creator live previews without requiring recipient passwords.
 * Deny-by-default.
 */
export async function isAuthorizedPreviewUser(
  request: NextRequest,
  giftOwnerId?: string
): Promise<{ isAuthorized: boolean; userId?: string; isOwner?: boolean; isDeveloper?: boolean }> {
  const user = await resolveAuthenticatedUserFromRequest(request);
  if (!user.authenticated || user.suspended || !user.userId) {
    return { isAuthorized: false };
  }

  const isOwner = Boolean(giftOwnerId && user.userId === giftOwnerId);
  const isDeveloper = Boolean(user.isDeveloper);

  if (isOwner || isDeveloper) {
    return {
      isAuthorized: true,
      userId: user.userId,
      isOwner,
      isDeveloper,
    };
  }

  return { isAuthorized: false };
}

/**
 * Revokes the current persistent session token (`jti`) and, on global logout,
 * invalidates all persistent + Supabase Auth sessions for the resolved caller.
 */
export async function revokeGlobalSessionForRequest(
  request: NextRequest,
  globalLogout: boolean = true
): Promise<void> {
  const sessionCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (sessionCookie) {
    const tokenInfo = await verifySessionExpiryToken(sessionCookie);
    if (tokenInfo.jti) {
      revokeSessionToken(tokenInfo.jti, tokenInfo.expiresAt);
    }
  }

  if (!globalLogout) {
    return;
  }

  const user = await resolveAuthenticatedUserFromRequest(request);
  if (!user.authenticated || !user.userId) {
    return;
  }

  revokeAllUserSessions(user.userId);

  try {
    const supabaseAdmin = createAdminClient();
    await supabaseAdmin.auth.admin.signOut(user.userId, 'global');
  } catch (revokeErr) {
    console.warn('Global session revocation note:', revokeErr);
  }
}
