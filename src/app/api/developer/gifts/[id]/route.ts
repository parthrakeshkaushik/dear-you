import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getAuthenticatedDeveloper, logDeveloperAction } from '@/lib/auth/roles';

const giftModerationSchema = z.object({
  action: z.enum(['pause', 'resume', 'unpublish', 'delete', 'restore']),
  reason: z.string().trim().max(500).optional(),
  confirm: z.boolean().optional(),
});
import { createAdminClient } from '@/lib/supabase/admin';
import { getGiftWithChildCollections } from '@/lib/gifts/fetch-gift';
import { isValidUuid } from '@/lib/security/path-and-url';
import { validateSlugParam } from '@/lib/security/query-validation';
import { MOCK_GIFTS } from '@/lib/mock-data';

interface RouteContext {
  params: {
    id: string; // can be gift ID or slug
  };
}

export async function GET(request: NextRequest, { params }: RouteContext) {
  const authCheck = await getAuthenticatedDeveloper(request);
  if (!authCheck.isDeveloper) {
    return NextResponse.json(
      { error: 'Forbidden: Platform Developer access required' },
      { status: 403 }
    );
  }

  const giftIdOrSlug = params.id;
  const isUuid = isValidUuid(giftIdOrSlug);
  const slugCheck = validateSlugParam(giftIdOrSlug);
  if (!isUuid && !slugCheck.valid) {
    return NextResponse.json(
      { error: 'Invalid gift ID or slug format.' },
      { status: 400 }
    );
  }

  try {
    const supabaseAdmin = createAdminClient();

    // Query gift by validated UUID or strict slug (safe parameterized eq filter)
    let query = supabaseAdmin.from('gifts').select('*');
    if (isUuid) {
      query = query.eq('id', giftIdOrSlug);
    } else {
      query = query.eq('slug', slugCheck.normalized);
    }

    const { data: giftRecord } = await query.maybeSingle();

    const targetSlug = giftRecord?.slug || giftIdOrSlug;
    let gift = await getGiftWithChildCollections(targetSlug);
    if (!gift && giftRecord) {
      gift = giftRecord as any;
    }

    if (!gift) {
      return NextResponse.json({ error: 'Gift not found' }, { status: 404 });
    }

    // Fetch owner details
    let owner = null;
    if (gift.owner_id) {
      const { data: ownerData } = await supabaseAdmin
        .from('admin_users')
        .select('id, email, display_name, account_status')
        .eq('id', gift.owner_id)
        .maybeSingle();
      owner = ownerData || null;
    }

    // Log the inspection action
    await logDeveloperAction({
      developerId: authCheck.userId,
      developerEmail: authCheck.email || 'developer',
      actionType: 'inspect_gift_content',
      targetGiftId: gift.id,
      details: {
        slug: gift.slug,
        title: gift.title,
        recipient: gift.recipient_name,
      },
    });

    // Strip sensitive password hash before returning
    const sanitizedGift = {
      ...gift,
      password_hash: undefined,
      owner,
    };

    return NextResponse.json({ gift: sanitizedGift });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest, { params }: RouteContext) {
  const authCheck = await getAuthenticatedDeveloper(request);
  if (!authCheck.isDeveloper) {
    return NextResponse.json(
      { error: 'Forbidden: Platform Developer access required' },
      { status: 403 }
    );
  }

  const giftIdOrSlug = params.id;
  const rawBody = await request.json().catch(() => ({}));
  const parsed = giftModerationSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid moderation payload.', issues: parsed.error.issues },
      { status: 400 }
    );
  }
  const { action, reason, confirm } = parsed.data;

  if (action === 'delete' && confirm !== true) {
    return NextResponse.json(
      { error: 'Explicit confirmation (confirm: true) is required to soft-delete a gift.' },
      { status: 400 }
    );
  }

  try {
    const supabaseAdmin = createAdminClient();

    let updatePayload: Record<string, any> = {
      moderated_by: authCheck.userId,
      moderated_at: new Date().toISOString(),
    };

    let actionType = 'moderation_action';

    switch (action) {
      case 'pause':
        updatePayload.moderation_status = 'paused';
        updatePayload.moderation_reason = reason || 'Paused by platform developer';
        actionType = 'gift_paused';
        break;

      case 'resume':
        updatePayload.moderation_status = 'active';
        updatePayload.moderation_reason = null;
        actionType = 'gift_unpaused';
        break;

      case 'unpublish':
        updatePayload.moderation_status = 'unpublished';
        updatePayload.moderation_reason = reason || 'Unpublished by platform developer';
        actionType = 'gift_unpublished';
        break;

      case 'delete':
        updatePayload.moderation_status = 'deleted';
        updatePayload.deleted_at = new Date().toISOString();
        updatePayload.deleted_by = authCheck.userId;
        updatePayload.deletion_reason = reason || 'Soft-deleted by developer moderation';
        actionType = 'gift_deleted';
        break;

      case 'restore':
        updatePayload.moderation_status = 'active';
        updatePayload.deleted_at = null;
        updatePayload.deleted_by = null;
        updatePayload.deletion_reason = null;
        actionType = 'gift_restored';
        break;

      default:
        return NextResponse.json(
          { error: `Invalid moderation action: ${action}` },
          { status: 400 }
        );
    }

    // Determine whether to match by validated UUID or slug
    let query = supabaseAdmin.from('gifts').update(updatePayload);
    if (isValidUuid(giftIdOrSlug)) {
      query = query.eq('id', giftIdOrSlug);
    } else {
      query = query.eq('slug', giftIdOrSlug);
    }

    const { data: updated } = await query.select().maybeSingle();

    const memGift =
      MOCK_GIFTS[giftIdOrSlug] ||
      Object.values(MOCK_GIFTS).find(
        (g) => g.id === giftIdOrSlug || g.slug === giftIdOrSlug
      );

    if (!updated && !memGift) {
      return NextResponse.json({ error: 'Gift not found' }, { status: 404 });
    }

    if (memGift) {
      memGift.moderation_status = updatePayload.moderation_status;
      if ('deleted_at' in updatePayload) {
        (memGift as any).deleted_at = updatePayload.deleted_at;
      }
    }

    // Log the moderation action
    await logDeveloperAction({
      developerId: authCheck.userId,
      developerEmail: authCheck.email || 'developer',
      actionType,
      targetGiftId: updated?.id || memGift?.id || giftIdOrSlug,
      details: {
        action,
        reason: reason || null,
        slug: updated?.slug || memGift?.slug || giftIdOrSlug,
      },
    });

    const resultGift = updated || memGift;
    if (resultGift?.slug) {
      try {
        revalidatePath(`/g/${resultGift.slug}`);
      } catch {}
    }

    return NextResponse.json({
      success: true,
      action,
      gift: resultGift ? { ...resultGift, password_hash: undefined } : null,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Internal server error' },
      { status: 500 }
    );
  }
}
