import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { createAdminClient } from '@/lib/supabase/admin';
import { MOCK_GIFTS } from '@/lib/mock-data';
import { requireGiftOwnership } from '@/lib/gifts/access-control';
import { isValidUuid } from '@/lib/security/path-and-url';
import {
  buildCanonicalGiftPhotoUrl,
  verifyPhotoStoragePathOwnership,
} from '@/lib/photos/photo-storage-server';

export const dynamic = 'force-dynamic';

/**
 * POST /api/gifts/[slug]/rescue-photos
 * Non-destructively upgrades legacy client-only `blob:` image_path entries on an existing gift
 * to permanent private-bucket URLs after the creator's browser uploads those files to Storage.
 * Strictly preserves status, published_at, captions, dates, passwords, and unrelated metadata.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { slug: string } }
) {
  try {
    const ownership = await requireGiftOwnership(request, params.slug);
    if (!ownership.ok) {
      return NextResponse.json({ error: ownership.error }, { status: ownership.status });
    }

    const body = await request.json().catch(() => ({}));
    const replacements = Array.isArray(body?.replacements) ? body.replacements : [];
    if (replacements.length === 0) {
      return NextResponse.json({ success: true, repairedCount: 0, memories: ownership.gift.memories || [] });
    }

    const gift = ownership.gift;
    const validMap = new Map<string, { oldBlobUrl: string; canonicalUrl: string }>();

    for (const item of replacements) {
      const memoryId = typeof item?.memoryId === 'string' ? item.memoryId : '';
      const oldBlobUrl = typeof item?.oldBlobUrl === 'string' ? item.oldBlobUrl : '';
      const storagePath = typeof item?.storagePath === 'string' ? item.storagePath : '';
      if (!memoryId || !oldBlobUrl.startsWith('blob:') || !storagePath) continue;

      const pathCheck = await verifyPhotoStoragePathOwnership(
        storagePath,
        ownership.user.userId,
        ownership.user.isDeveloper,
        gift.id
      );
      if (!pathCheck.ok) {
        return NextResponse.json({ error: pathCheck.error }, { status: pathCheck.status });
      }

      validMap.set(memoryId, {
        oldBlobUrl,
        canonicalUrl: buildCanonicalGiftPhotoUrl(gift.id, storagePath),
      });
    }

    if (validMap.size === 0) {
      return NextResponse.json({ success: true, repairedCount: 0, memories: gift.memories || [] });
    }

    const existingMemories = Array.isArray(gift.memories) ? gift.memories : [];
    let repairedCount = 0;
    const updatedMemories = existingMemories.map((m: any) => {
      const match = validMap.get(m?.id);
      if (match && typeof m?.image_path === 'string' && m.image_path === match.oldBlobUrl) {
        repairedCount++;
        return {
          ...m,
          image_path: match.canonicalUrl,
        };
      }
      return m;
    });

    if (repairedCount === 0) {
      return NextResponse.json({ success: true, repairedCount: 0, memories: existingMemories });
    }

    const updatedThemeConfig = {
      ...(gift.theme_config || {}),
      memories: updatedMemories,
    };
    const updatedAt = new Date().toISOString();

    if (MOCK_GIFTS[gift.slug]) {
      MOCK_GIFTS[gift.slug] = {
        ...MOCK_GIFTS[gift.slug],
        memories: updatedMemories,
        theme_config: updatedThemeConfig,
        updated_at: updatedAt,
      };
    }

    if (isValidUuid(gift.id)) {
      const supabaseAdmin = createAdminClient();
      let updateQuery = supabaseAdmin
        .from('gifts')
        .update({
          theme_config: updatedThemeConfig,
          updated_at: updatedAt,
        })
        .eq('id', gift.id);

      if (!ownership.user.isDeveloper) {
        updateQuery = updateQuery.eq('owner_id', ownership.user.userId);
      }

      const { error } = await updateQuery;
      if (error) {
        return NextResponse.json(
          { error: 'Failed to save repaired photo references.' },
          { status: 500 }
        );
      }
    }

    try {
      revalidatePath(`/g/${gift.slug}`);
      revalidatePath(`/g/${gift.slug}/preview`);
      revalidatePath('/admin/gifts');
    } catch {}

    return NextResponse.json({
      success: true,
      repairedCount,
      memories: updatedMemories,
    });
  } catch (err: any) {
    console.error('Rescue photos error:', err);
    return NextResponse.json({ error: err?.message || 'Failed to repair photos.' }, { status: 500 });
  }
}
