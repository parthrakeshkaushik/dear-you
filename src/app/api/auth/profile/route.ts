import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  resolveAuthenticatedUserFromRequest,
  verifyDeveloperRole,
  findDisallowedPrivilegedFields,
} from '@/lib/auth/roles';

export const dynamic = 'force-dynamic';

const RESTRICTED_PROFILE_FIELDS = [
  'role',
  'account_status',
  'accountStatus',
  'accountType',
  'isDeveloper',
  'isAdmin',
  'is_super_admin',
  'app_metadata',
  'user_metadata',
  'email_verified',
  'phone_verified',
  'registration_method',
  'permissions',
  'suspended_at',
  'suspension_reason',
  'id',
  'userId',
] as const;

/**
 * GET /api/auth/profile
 * Returns the currently authenticated user's genuine profile details.
 * Strictly uses server-verified session, suspension status, and role verification.
 */
export async function GET(request: NextRequest) {
  try {
    const authUser = await resolveAuthenticatedUserFromRequest(request);

    if (authUser.suspended) {
      return NextResponse.json(
        { error: 'Account suspended. Contact platform support.' },
        { status: 403 }
      );
    }

    if (!authUser.authenticated || !authUser.userId) {
      return NextResponse.json(
        { error: 'Unauthorized: Please sign in to view your profile.' },
        { status: 401 }
      );
    }

    const supabaseAdmin = createAdminClient();
    const userId = authUser.userId;

    // 1. Fetch from admin_users profile table
    const { data: dbUser } = await supabaseAdmin
      .from('admin_users')
      .select('id, email, display_name, role, account_status, created_at')
      .eq('id', userId)
      .maybeSingle();

    // 2. Fetch from Supabase Auth identity
    let authIdentity: any = null;
    try {
      const { data } = await supabaseAdmin.auth.admin.getUserById(userId);
      authIdentity = data?.user || null;
    } catch (authLookupErr) {
      console.warn('Supabase Auth user lookup note:', authLookupErr);
    }

    const email = (
      dbUser?.email ||
      authIdentity?.email ||
      authUser.email ||
      ''
    ).toLowerCase().trim();

    if (!email) {
      return NextResponse.json(
        { error: 'Account email could not be resolved.' },
        { status: 404 }
      );
    }

    if (dbUser?.account_status === 'suspended') {
      return NextResponse.json(
        { error: 'Account suspended. Contact platform support.' },
        { status: 403 }
      );
    }

    const devCheck = await verifyDeveloperRole({ userId, email });
    const isDeveloper = devCheck.isDeveloper;

    const displayName =
      dbUser?.display_name ||
      authIdentity?.user_metadata?.display_name ||
      authIdentity?.user_metadata?.full_name ||
      authIdentity?.user_metadata?.name ||
      null;

    const avatarUrl =
      authIdentity?.user_metadata?.avatar_url ||
      authIdentity?.user_metadata?.picture ||
      null;

    const createdAt = dbUser?.created_at || authIdentity?.created_at || null;

    return NextResponse.json({
      success: true,
      user: {
        id: userId,
        email,
        displayName,
        role: isDeveloper ? 'developer' : 'creator',
        accountType: isDeveloper ? 'Developer' : 'Creator',
        accountStatus: dbUser?.account_status || 'active',
        avatarUrl,
        createdAt,
      },
    });
  } catch (error: any) {
    console.error('Error in GET /api/auth/profile:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to fetch user profile.' },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/auth/profile
 * Updates the user's editable profile information (Full Name / Display Name).
 * Rejects email tampering and any attempt to modify privileged role/status fields.
 */
export async function PUT(request: NextRequest) {
  try {
    const authUser = await resolveAuthenticatedUserFromRequest(request);

    if (authUser.suspended) {
      return NextResponse.json(
        { error: 'Account suspended. Profile updates are denied.' },
        { status: 403 }
      );
    }

    if (!authUser.authenticated || !authUser.userId) {
      return NextResponse.json(
        { error: 'Unauthorized: Please sign in to update profile.' },
        { status: 401 }
      );
    }

    const body = await request.json();
    const { displayName, email: attemptedEmailChange } = body;

    // Disallow arbitrary email tampering
    if (attemptedEmailChange !== undefined) {
      return NextResponse.json(
        {
          error:
            'Authenticated email address cannot be changed directly. Please use the secure email change and verification procedure.',
        },
        { status: 400 }
      );
    }

    // Explicitly block modification of privileged or immutable fields (role, account_status, verification flags)
    const disallowed = findDisallowedPrivilegedFields(body, RESTRICTED_PROFILE_FIELDS);
    if (disallowed.length > 0) {
      return NextResponse.json(
        { error: 'Forbidden: Privileged account fields cannot be modified through profile updates.' },
        { status: 403 }
      );
    }

    const trimmedName = typeof displayName === 'string' ? displayName.trim() : '';
    if (!trimmedName) {
      return NextResponse.json(
        { error: 'Full name cannot be blank.' },
        { status: 400 }
      );
    }

    if (trimmedName.length > 70) {
      return NextResponse.json(
        { error: 'Full name must be 70 characters or fewer.' },
        { status: 400 }
      );
    }

    const supabaseAdmin = createAdminClient();
    const userId = authUser.userId;

    // 1. Update only safe editable display_name column in admin_users
    const { error: dbErr } = await supabaseAdmin
      .from('admin_users')
      .update({ display_name: trimmedName })
      .eq('id', userId);

    if (dbErr) {
      console.warn('admin_users update note:', dbErr.message);
    }

    // 2. Preserve existing user_metadata while updating display_name only (never app_metadata)
    try {
      const { data: existingAuth } = await supabaseAdmin.auth.admin.getUserById(userId);
      const existingMeta = existingAuth?.user?.user_metadata || {};
      await supabaseAdmin.auth.admin.updateUserById(userId, {
        user_metadata: {
          ...existingMeta,
          display_name: trimmedName,
          full_name: trimmedName,
        },
      });
    } catch (metaErr) {
      console.warn('Supabase Auth metadata update note:', metaErr);
    }

    return NextResponse.json({
      success: true,
      message: 'Profile updated successfully.',
      displayName: trimmedName,
    });
  } catch (error: any) {
    console.error('Error in PUT /api/auth/profile:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to update user profile.' },
      { status: 500 }
    );
  }
}
