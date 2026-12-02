import { NextRequest, NextResponse } from 'next/server';
import { clearSessionCookies } from '@/lib/auth/persistent-session';
import { revokeGlobalSessionForRequest } from '@/lib/auth/roles';

export async function POST(request: NextRequest) {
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
