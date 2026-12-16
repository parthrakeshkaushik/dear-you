import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { MOCK_GIFTS } from '@/lib/mock-data';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireGiftOwnership } from '@/lib/gifts/access-control';
import { isValidUuid } from '@/lib/security/path-and-url';
import { buildSchemaFilteredPayload, runSchemaResilientGiftMutation } from '@/lib/gifts/db-write';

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
    const {
      expiry_enabled = false,
      expires_at = null,
      expiry_timezone = 'Asia/Kolkata',
      expiry_heading,
      expiry_message,
    } = body;

    const gift = { ...ownership.gift };
    const nowIso = new Date().toISOString();

    // 1. Update In-Memory / Object Record
    gift.status = 'published';
    gift.moderation_status = 'active';
    gift.expiry_enabled = Boolean(expiry_enabled);
    gift.expires_at = expiry_enabled ? expires_at : null;
    gift.expiry_timezone = expiry_timezone;
    if (expiry_heading) gift.expiry_heading = expiry_heading;
    if (expiry_message) gift.expiry_message = expiry_message;
    gift.republished_at = nowIso;
    gift.updated_at = nowIso;

    if (MOCK_GIFTS[slug]) {
      MOCK_GIFTS[slug] = gift;
    }

    // 2. Persist to Supabase database if connected
    try {
      const supabaseAdmin = createAdminClient();
      const republishPayload = {
        status: 'published',
        moderation_status: 'active',
        expiry_enabled: Boolean(expiry_enabled),
        expires_at: expiry_enabled ? expires_at : null,
        expiry_timezone,
        expiry_heading: gift.expiry_heading || null,
        expiry_message: gift.expiry_message || null,
        republished_at: nowIso,
        updated_at: nowIso,
      };
      await runSchemaResilientGiftMutation(async (stripped) => {
        let updateQuery = supabaseAdmin
          .from('gifts')
          .update(buildSchemaFilteredPayload(republishPayload, stripped))
          .eq('id', gift.id);

        if (!ownership.user.isDeveloper) {
          updateQuery = updateQuery.eq('owner_id', ownership.user.userId);
        }
        return await updateQuery;
      });

      // Audit Log Entry
      await supabaseAdmin.from('developer_audit_logs').insert({
        developer_id: isValidUuid(ownership.user.userId) ? ownership.user.userId : null,
        developer_email: ownership.user.email || 'creator@republish',
        action_type: 'gift_republished',
        target_gift_id: gift.id,
        target_gift_title: gift.title,
        details: {
          previous_status: 'expired',
          new_status: 'published',
          expiry_enabled: Boolean(expiry_enabled),
          new_expires_at: expiry_enabled ? expires_at : null,
        },
        ip_address: request.headers.get('x-forwarded-for') || '127.0.0.1',
      });
    } catch (dbErr) {
      console.warn('Database republish persistence note:', dbErr);
    }

    try {
      revalidatePath(`/g/${gift.slug}`);
      revalidatePath('/admin/gifts');
    } catch {}

    return NextResponse.json({
      success: true,
      message: `"${gift.title}" has been republished successfully! The recipient can now visit /g/${gift.slug} again.`,
      gift: { ...gift, password_hash: undefined },
    });
  } catch (error: any) {
    console.error('Republish gift error:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to republish gift.' },
      { status: 500 }
    );
  }
}
