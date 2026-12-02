import { NextRequest, NextResponse } from 'next/server';
import { resolveAuthenticatedUserFromRequest } from '@/lib/auth/roles';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  getPlatformContentLimits,
  updatePlatformContentLimits,
} from '@/lib/config/content-limits';

export const dynamic = 'force-dynamic';

/**
 * GET /api/config/content-limits
 * Authenticated endpoint allowing creators and developers to inspect active gift content limits.
 * Deny-by-default: requires an active, non-suspended authenticated session.
 */
export async function GET(request: NextRequest) {
  const user = await resolveAuthenticatedUserFromRequest(request);
  if (user.suspended) {
    return NextResponse.json({ error: 'Account suspended.' }, { status: 403 });
  }
  if (!user.authenticated) {
    return NextResponse.json({ error: 'Unauthorized: Authentication required.' }, { status: 401 });
  }

  try {
    const supabaseAdmin = createAdminClient();
    const { data: dbSetting } = await supabaseAdmin
      .from('platform_settings')
      .select('setting_value')
      .eq('setting_key', 'content_limits')
      .maybeSingle();

    if (dbSetting?.setting_value) {
      updatePlatformContentLimits(dbSetting.setting_value);
    }
  } catch {
    // Non-blocking fallback to active in-memory limits
  }

  return NextResponse.json({
    limits: getPlatformContentLimits(),
  });
}
