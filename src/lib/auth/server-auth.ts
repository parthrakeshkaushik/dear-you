import { cookies, headers } from 'next/headers';
import { createServerClient } from '@supabase/ssr';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  verifySessionExpiryToken,
  SESSION_COOKIE_NAME,
} from '@/lib/auth/persistent-session';
import { verifyDeveloperRole } from '@/lib/auth/roles';
import { isValidUuid } from '@/lib/security/path-and-url';

export interface VerifiedUser {
  id: string;
  email?: string;
  role: 'developer' | 'creator';
}

/**
 * Resolves the authenticated, active user from cookies and authorization headers.
 * Supports persistent session tokens, Supabase SSR chunked cookies, and Bearer tokens.
 * Enforces suspension checks and server-side developer role verification (deny-by-default).
 */
export async function getVerifiedUserFromCookies(): Promise<VerifiedUser | null> {
  let candidateUserId: string | null = null;
  let candidateEmail: string | null = null;

  try {
    const cookieStore = await cookies();

    // 1. Check custom persistent session cookie
    const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    if (sessionCookie) {
      const sessionCheck = await verifySessionExpiryToken(sessionCookie);
      if (sessionCheck.valid && sessionCheck.userId) {
        candidateUserId = sessionCheck.userId;
        candidateEmail = sessionCheck.email || null;
      }
    }

    // 2. Check Supabase SSR session cookies via createServerClient (supports chunked cookies)
    if (!candidateUserId || !candidateEmail) {
      try {
        const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder.supabase.co';
        const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'placeholder-anon-key';
        const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
          cookies: {
            getAll() {
              return cookieStore.getAll();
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
      } catch {}
    }

    // 3. Check Supabase auth bearer header if available
    if (!candidateUserId) {
      const headerStore = await headers();
      const authHeader = headerStore.get('authorization');
      if (authHeader?.startsWith('Bearer ')) {
        const token = authHeader.replace('Bearer ', '').trim();
        if (token) {
          const supabaseAdmin = createAdminClient();
          const {
            data: { user },
          } = await supabaseAdmin.auth.getUser(token);
          if (user?.id) {
            candidateUserId = user.id;
            candidateEmail = user.email || null;
          }
        }
      }
    }
  } catch (err) {
    console.warn('User session resolution warning:', err);
  }

  if (!candidateUserId) {
    return null;
  }

  // Enforce suspension check against admin_users
  if (isValidUuid(candidateUserId)) {
    try {
      const supabaseAdmin = createAdminClient();
      const { data: dbUser } = await supabaseAdmin
        .from('admin_users')
        .select('email, account_status')
        .eq('id', candidateUserId)
        .maybeSingle();

      if (dbUser?.account_status === 'suspended') {
        return null;
      }
      if (!candidateEmail && dbUser?.email) {
        candidateEmail = dbUser.email;
      }
    } catch {}
  }

  // Determine user role strictly server-side
  const devCheck = await verifyDeveloperRole({
    userId: candidateUserId,
    email: candidateEmail || undefined,
  });

  return {
    id: devCheck.userId || candidateUserId,
    email: devCheck.email || candidateEmail || undefined,
    role: devCheck.isDeveloper ? 'developer' : 'creator',
  };
}
