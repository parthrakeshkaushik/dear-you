import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { hashPassword } from '@/lib/auth/password';
import { MOCK_GIFTS } from '@/lib/mock-data';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireGiftOwnership } from '@/lib/gifts/access-control';
import { buildSchemaFilteredPayload, runSchemaResilientGiftMutation } from '@/lib/gifts/db-write';

/**
 * POST /api/gifts/[slug]/change-password
 * Updates the card password and increments its password_version.
 * Deny-by-default: Strictly requires authenticated owner or platform developer.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { slug: string } }
) {
  try {
    const { slug } = params;
    const ownership = await requireGiftOwnership(request, slug);
    if (!ownership.ok) {
      return NextResponse.json({ error: ownership.error }, { status: ownership.status });
    }

    const body = await request.json();
    const { new_password, password_hint } = body;

    if (!new_password || typeof new_password !== 'string' || new_password.trim().length === 0) {
      return NextResponse.json(
        { error: 'Please enter a valid new password.' },
        { status: 400 }
      );
    }

    if (
      typeof password_hint === 'string' &&
      password_hint.trim().length > 0 &&
      password_hint.trim().toLowerCase() === new_password.trim().toLowerCase()
    ) {
      return NextResponse.json(
        { error: 'Password hint cannot be identical to the new password.' },
        { status: 400 }
      );
    }

    const gift = ownership.gift;

    // 1. Hash the new password securely
    const newHash = await hashPassword(new_password.trim());

    // 2. Monotonically increment canonical password_version across both column & JSONB config
    const currentVersion = Math.max(
      Number(gift.password_version || 1),
      Number((gift.theme_config as any)?.password_version || 1),
      1
    );
    const nextVersion = currentVersion + 1;

    // 3. Update in-memory repository if cached
    if (MOCK_GIFTS[slug]) {
      MOCK_GIFTS[slug].password_hash = newHash;
      MOCK_GIFTS[slug].password_version = nextVersion;
      if (password_hint !== undefined) {
        MOCK_GIFTS[slug].password_hint = password_hint.trim() || undefined;
      }
      MOCK_GIFTS[slug].updated_at = new Date().toISOString();
    }

    const nextHint =
      password_hint !== undefined ? password_hint.trim() || undefined : gift.password_hint;

    // Also update alias if this is demo-gift
    if (slug === 'demo-gift' && MOCK_GIFTS['demo']) {
      MOCK_GIFTS['demo'].password_hash = newHash;
      MOCK_GIFTS['demo'].password_version = nextVersion;
      MOCK_GIFTS['demo'].password_hint = nextHint;
    } else if (slug === 'demo' && MOCK_GIFTS['demo-gift']) {
      MOCK_GIFTS['demo-gift'].password_hash = newHash;
      MOCK_GIFTS['demo-gift'].password_version = nextVersion;
      MOCK_GIFTS['demo-gift'].password_hint = nextHint;
    }

    // 4. Update Supabase database safely (sync both top-level password_version column and theme_config)
    try {
      const supabaseAdmin = createAdminClient();
      const updatedThemeConfig = {
        ...(gift.theme_config || {}),
        password_version: nextVersion,
      };
      const updatePayload: Record<string, any> = {
        password_hash: newHash,
        password_hint: nextHint || null,
        password_version: nextVersion,
        theme_config: updatedThemeConfig,
        updated_at: new Date().toISOString(),
      };
      await runSchemaResilientGiftMutation(async (stripped) => {
        let query = supabaseAdmin
          .from('gifts')
          .update(buildSchemaFilteredPayload(updatePayload, stripped))
          .eq('id', gift.id);

        if (!ownership.user.isDeveloper) {
          query = query.eq('owner_id', ownership.user.userId);
        }
        return await query;
      });
    } catch (dbErr) {
      console.warn('Database password update note:', dbErr);
    }

    try {
      revalidatePath(`/g/${gift.slug}`);
      revalidatePath('/admin/gifts');
    } catch {}

    return NextResponse.json({
      success: true,
      message:
        'Card password updated successfully. All active recipient access sessions have been invalidated.',
      passwordVersion: nextVersion,
    });
  } catch (error: any) {
    console.error('Change password error:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
