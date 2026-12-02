import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthenticatedDeveloper } from '@/lib/auth/roles';

/**
 * Developer-only auto-confirm administrative helper.
 * Deny-by-default: Strictly restricted to authenticated platform developers.
 */
export async function POST(request: NextRequest) {
  const authCheck = await getAuthenticatedDeveloper(request);
  if (!authCheck.isDeveloper) {
    return NextResponse.json(
      { error: 'Forbidden: Platform Developer authorization required.' },
      { status: 403 }
    );
  }

  try {
    const body = await request.json();
    const { email } = body;

    if (!email || typeof email !== 'string') {
      return NextResponse.json({ error: 'Email is required' }, { status: 400 });
    }

    const cleanEmail = email.trim().toLowerCase();
    const supabaseAdmin = createAdminClient();

    const { data: usersList } = await supabaseAdmin.auth.admin.listUsers();
    const user = usersList?.users?.find(
      (u) => u.email?.toLowerCase() === cleanEmail
    );

    if (user && !user.email_confirmed_at) {
      await supabaseAdmin.auth.admin.updateUserById(user.id, {
        email_confirm: true,
        user_metadata: {
          ...user.user_metadata,
          email_verified: true,
        },
      });
      return NextResponse.json({ success: true, confirmed: true });
    }

    return NextResponse.json({ success: true, confirmed: !!user?.email_confirmed_at });
  } catch (error: any) {
    console.warn('Auto-confirm helper error:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
