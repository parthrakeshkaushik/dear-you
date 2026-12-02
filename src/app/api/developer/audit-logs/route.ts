import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedDeveloper, logDeveloperAction } from '@/lib/auth/roles';
import { createAdminClient } from '@/lib/supabase/admin';
import { isValidUuid } from '@/lib/security/path-and-url';

export async function GET(request: NextRequest) {
  const authCheck = await getAuthenticatedDeveloper(request);
  if (!authCheck.isDeveloper) {
    return NextResponse.json(
      { error: 'Forbidden: Platform Developer access required' },
      { status: 403 }
    );
  }

  try {
    const supabaseAdmin = createAdminClient();

    const { data: logsData, error } = await supabaseAdmin
      .from('developer_audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200);

    const logs = logsData || [];

    return NextResponse.json({ logs });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const authCheck = await getAuthenticatedDeveloper(request);
  if (!authCheck.isDeveloper) {
    return NextResponse.json(
      { error: 'Forbidden: Platform Developer access required' },
      { status: 403 }
    );
  }

  try {
    const body = await request.json().catch(() => ({}));
    const { actionType, targetUserId, targetGiftId, details } = body;

    if (typeof actionType !== 'string' || !/^[a-z0-9_]{2,64}$/i.test(actionType)) {
      return NextResponse.json(
        { error: 'Valid actionType identifier is required.' },
        { status: 400 }
      );
    }

    if (targetUserId !== undefined && targetUserId !== null && !isValidUuid(String(targetUserId))) {
      return NextResponse.json(
        { error: 'Invalid targetUserId format.' },
        { status: 400 }
      );
    }

    if (
      targetGiftId !== undefined &&
      targetGiftId !== null &&
      !isValidUuid(String(targetGiftId)) &&
      !/^[a-zA-Z0-9_-]{1,120}$/.test(String(targetGiftId))
    ) {
      return NextResponse.json(
        { error: 'Invalid targetGiftId format.' },
        { status: 400 }
      );
    }

    await logDeveloperAction({
      developerId: authCheck.userId,
      developerEmail: authCheck.email || 'developer',
      actionType,
      targetUserId,
      targetGiftId,
      details: details && typeof details === 'object' ? details : undefined,
    });

    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Internal server error' },
      { status: 500 }
    );
  }
}
