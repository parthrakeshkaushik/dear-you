import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import {
  verifySessionExpiryToken,
  clearSessionCookies,
  SESSION_COOKIE_NAME,
} from '@/lib/auth/persistent-session';

const AUTHORIZED_DEVELOPER_EMAILS = [
  'kaushikparth363@gmail.com',
  'kaushikparth353@gmail.com',
];

/**
 * Checks if the user is an authorized platform developer/super admin.
 * Strictly requires an authenticated email on the allowlist (deny-by-default).
 */
function isDevUser(
  email?: string | null,
  _appMeta?: Record<string, any>,
  _sessionRole?: string | null
): boolean {
  const clean = (email || '').trim().toLowerCase();
  if (!clean) return false;
  const envEmails = (process.env.DEVELOPER_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return (
    AUTHORIZED_DEVELOPER_EMAILS.some((dev) => dev.toLowerCase() === clean) ||
    envEmails.includes(clean)
  );
}

function buildContentSecurityPolicy(nonce: string): string {
  const isDev = process.env.NODE_ENV !== 'production';
  const scriptSrc = [
    "'self'",
    `'nonce-${nonce}'`,
    'https://challenges.cloudflare.com',
    ...(isDev ? ["'unsafe-eval'"] : []),
  ].join(' ');

  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https:",
    "font-src 'self' https://fonts.gstatic.com data:",
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://challenges.cloudflare.com",
    "frame-src https://challenges.cloudflare.com",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

function getAllowedOrigins(request: NextRequest): Set<string> {
  const allowed = new Set<string>([
    request.nextUrl.origin,
    'https://dear-you-wine.vercel.app',
  ]);
  for (const envDomain of [
    process.env.VERCEL_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
  ]) {
    if (envDomain?.trim()) {
      allowed.add(`https://${envDomain.trim().replace(/^https?:\/\//, '')}`);
    }
  }
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) {
    try {
      allowed.add(new URL(configured).origin);
    } catch {}
  }
  const reqHost = request.headers.get('host')?.trim() || '';
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(reqHost)) {
    allowed.add(`http://${reqHost}`);
  }
  if (process.env.NODE_ENV !== 'production') {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
  }
  return allowed;
}

function applySecurityHeaders(
  target: NextResponse,
  cspHeader: string
): NextResponse {
  target.headers.set('Content-Security-Policy', cspHeader);
  target.headers.set('X-Content-Type-Options', 'nosniff');
  target.headers.set('X-Frame-Options', 'DENY');
  target.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  target.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  target.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  if (process.env.NODE_ENV === 'production') {
    target.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  return target;
}

/**
 * Creates a redirect response that preserves all modified and refreshed cookies and security headers.
 * Essential for Next.js middleware with @supabase/ssr so tokens are never lost.
 */
function makeRedirectWithCookies(
  url: URL | string,
  sourceResponse: NextResponse,
  cspHeader: string
): NextResponse {
  const redirectResponse = NextResponse.redirect(url);
  sourceResponse.cookies.getAll().forEach((cookie) => {
    redirectResponse.cookies.set(cookie.name, cookie.value, cookie);
  });
  return applySecurityHeaders(redirectResponse, cspHeader);
}

export async function middleware(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const cspHeader = buildContentSecurityPolicy(nonce);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', cspHeader);

  let response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  const pathname = request.nextUrl.pathname;

  // Strict CORS preflight and CSRF Origin / Sec-Fetch-Site validation on API endpoints
  if (pathname.startsWith('/api/')) {
    const allowedOrigins = getAllowedOrigins(request);
    const reqOrigin = request.headers.get('origin')?.trim() || '';
    const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase() || '';

    if (request.method === 'OPTIONS') {
      if (!reqOrigin || !allowedOrigins.has(reqOrigin)) {
        return applySecurityHeaders(
          NextResponse.json({ error: 'CORS origin not allowed.' }, { status: 403 }),
          cspHeader
        );
      }
      const preflight = new NextResponse(null, { status: 204 });
      preflight.headers.set('Access-Control-Allow-Origin', reqOrigin);
      preflight.headers.set('Access-Control-Allow-Credentials', 'true');
      preflight.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      preflight.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      preflight.headers.set('Vary', 'Origin');
      return applySecurityHeaders(preflight, cspHeader);
    }

    const isMutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method);
    if (isMutating) {
      if (secFetchSite === 'cross-site' || (reqOrigin && !allowedOrigins.has(reqOrigin))) {
        return applySecurityHeaders(
          NextResponse.json(
            { error: 'Forbidden: Untrusted cross-origin request rejected.' },
            { status: 403 }
          ),
          cspHeader
        );
      }
    }

    if (reqOrigin && allowedOrigins.has(reqOrigin)) {
      response.headers.set('Access-Control-Allow-Origin', reqOrigin);
      response.headers.set('Access-Control-Allow-Credentials', 'true');
      response.headers.set('Vary', 'Origin');
    }
  }

  const isDeveloperApiRoute = pathname.startsWith('/api/developer');
  const isProtectedPageRoute = pathname.startsWith('/admin') || pathname.startsWith('/developer');
  const isProtectedRoute = isProtectedPageRoute || isDeveloperApiRoute;
  const isAuthRoute = pathname === '/login';

  // Skip heavy session lookups on public / unguarded routes while still enforcing CSP + security headers
  if (!isProtectedRoute && !isAuthRoute) {
    return applySecurityHeaders(response, cspHeader);
  }

  // 1. Validate custom persistent session expiry token (cryptographically signed)
  const sessionCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  let hasValidPersistentSession = false;
  let isSessionExpired = false;
  let sessionUserId: string | null = null;
  let sessionUserEmail: string | null = null;
  let sessionUserRole: string | null = null;

  if (sessionCookie) {
    const check = await verifySessionExpiryToken(sessionCookie);
    if (check.valid) {
      hasValidPersistentSession = true;
      sessionUserId = check.userId || null;
      sessionUserEmail = check.email || null;
      sessionUserRole = check.role || null;
    } else if (check.expired) {
      isSessionExpired = true;
    }
  }

  // 2. Check Supabase auth session with chunked cookie support
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder.supabase.co';
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'placeholder-anon-key';

  let hasSupabaseUser = false;
  let supabaseUserEmail = '';
  let supabaseUserAppMetadata: Record<string, any> = {};

  try {
    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: Array<{ name: string; value: string; options?: any }>) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({
            request: {
              headers: requestHeaders,
            },
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    });

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (user) {
      hasSupabaseUser = true;
      supabaseUserEmail = (user.email || user.user_metadata?.email || '').toLowerCase().trim();
      supabaseUserAppMetadata = user.app_metadata || {};
    }
  } catch {
    // Non-blocking fallback for offline or network latency
  }

  // 3. Protected Routes Gatekeeper (/admin, /developer, and /api/developer)
  if (isProtectedRoute) {
    // Allow bearer-authenticated API callers to proceed to route-level validation
    const hasBearerToken = Boolean(
      isDeveloperApiRoute && request.headers.get('authorization')?.startsWith('Bearer ')
    );

    // If the configured session duration has expired
    if (isSessionExpired && !hasSupabaseUser) {
      if (isDeveloperApiRoute) {
        const res = NextResponse.json(
          { error: 'Session expired. Please sign in again.' },
          { status: 401 }
        );
        clearSessionCookies(res);
        return applySecurityHeaders(res, cspHeader);
      }
      const redirectUrl = new URL('/login?expired=true', request.url);
      const redirectRes = makeRedirectWithCookies(redirectUrl, response, cspHeader);
      clearSessionCookies(redirectRes);
      return redirectRes;
    }

    // If neither Supabase user nor verified persistent session exists
    if (!hasSupabaseUser && !hasValidPersistentSession && !hasBearerToken) {
      if (isDeveloperApiRoute) {
        return applySecurityHeaders(
          NextResponse.json(
            { error: 'Unauthorized: Authentication required.' },
            { status: 401 }
          ),
          cspHeader
        );
      }
      const redirectUrl = new URL('/login', request.url);
      return makeRedirectWithCookies(redirectUrl, response, cspHeader);
    }

    // Strict Role-Based Server-Side Enforcement for /developer and /api/developer routes
    if ((pathname.startsWith('/developer') || isDeveloperApiRoute) && !hasBearerToken) {
      const effectiveEmail = supabaseUserEmail || sessionUserEmail;
      const isAuthorizedDev = isDevUser(effectiveEmail, supabaseUserAppMetadata, sessionUserRole);
      if (!isAuthorizedDev) {
        if (isDeveloperApiRoute) {
          return applySecurityHeaders(
            NextResponse.json(
              { error: 'Forbidden: Platform Developer access required.' },
              { status: 403 }
            ),
            cspHeader
          );
        }
        // Unauthorized creator attempting to access /developer directly is redirected to /admin
        const forbiddenUrl = new URL('/admin?unauthorized=true', request.url);
        return makeRedirectWithCookies(forbiddenUrl, response, cspHeader);
      }
    }
  }

  // 4. Auth Route Redirect (/login)
  // If user already has an active, valid session, smoothly direct them to their console
  if (isAuthRoute) {
    const isExplicitExpired = request.nextUrl.searchParams.get('expired') === 'true';
    const isExplicitLoggedOut = request.nextUrl.searchParams.get('logged_out') === 'true';

    if (!isExplicitExpired && !isExplicitLoggedOut) {
      if ((hasSupabaseUser || hasValidPersistentSession) && !isSessionExpired) {
        const effectiveEmail = supabaseUserEmail || sessionUserEmail;
        const isDev = isDevUser(effectiveEmail, supabaseUserAppMetadata, sessionUserRole);
        const targetUrl = new URL(isDev ? '/developer' : '/admin', request.url);
        return makeRedirectWithCookies(targetUrl, response, cspHeader);
      }
    }
  }

  return applySecurityHeaders(response, cspHeader);
}

export const config = {
  matcher: [
    '/admin/:path*',
    '/developer/:path*',
    '/api/developer/:path*',
    '/login',
    '/((?!_next/static|_next/image|favicon\\.ico|brand/|audio/|apple-icon\\.png|icon\\.png|opengraph-image\\.png|twitter-image\\.png|site\\.webmanifest).*)',
  ],
};
