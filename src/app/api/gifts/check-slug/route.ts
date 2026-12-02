import { NextRequest, NextResponse } from 'next/server';
import { MOCK_GIFTS } from '@/lib/mock-data';
import { createAdminClient } from '@/lib/supabase/admin';
import { validateSlugFormat } from '@/lib/gifts/slug-rules';
import { resolveAuthenticatedUserFromRequest } from '@/lib/auth/roles';

export async function GET(request: NextRequest) {
  try {
    const authUser = await resolveAuthenticatedUserFromRequest(request);
    if (authUser.suspended) {
      return NextResponse.json({ error: 'Account suspended.' }, { status: 403 });
    }
    if (!authUser.authenticated || !authUser.userId) {
      return NextResponse.json(
        { available: false, valid: false, reason: 'Unauthorized: Authentication required.' },
        { status: 401 }
      );
    }

    const rawSlug = request.nextUrl.searchParams.get('slug') || '';
    const currentGiftId = request.nextUrl.searchParams.get('currentGiftId') || null;

    // 1. Format and reserved route validation
    const validation = validateSlugFormat(rawSlug);
    if (!validation.valid) {
      return NextResponse.json({
        available: false,
        valid: false,
        reason: validation.error,
        normalized: validation.normalized,
      });
    }

    const normalizedSlug = validation.normalized;

    // 2. Check in-memory repository for collision
    const existingMemGift =
      MOCK_GIFTS[normalizedSlug] ||
      Object.values(MOCK_GIFTS).find((g) => g.slug === normalizedSlug);

    if (existingMemGift) {
      const ownsExisting =
        existingMemGift.owner_id === authUser.userId || authUser.isDeveloper;
      if (currentGiftId && existingMemGift.id === currentGiftId && ownsExisting) {
        return NextResponse.json({
          available: true,
          valid: true,
          normalized: normalizedSlug,
          isCurrentGift: true,
          message: 'Current URL of this gift.',
        });
      }

      return NextResponse.json({
        available: false,
        valid: true,
        reason: 'This URL is already taken. Please choose another one.',
        normalized: normalizedSlug,
      });
    }

    // 3. Check Supabase database
    try {
      const supabaseAdmin = createAdminClient();
      const { data: dbGift, error: dbErr } = await supabaseAdmin
        .from('gifts')
        .select('id, slug, owner_id')
        .eq('slug', normalizedSlug)
        .maybeSingle();

      if (dbErr && dbErr.code !== 'PGRST116') {
        console.warn('Slug check database lookup warning:', dbErr.message);
      }

      if (dbGift) {
        const ownsExisting =
          dbGift.owner_id === authUser.userId || authUser.isDeveloper;
        if (currentGiftId && dbGift.id === currentGiftId && ownsExisting) {
          return NextResponse.json({
            available: true,
            valid: true,
            normalized: normalizedSlug,
            isCurrentGift: true,
            message: 'Current URL of this gift.',
          });
        }

        return NextResponse.json({
          available: false,
          valid: true,
          reason: 'This URL is already taken. Please choose another one.',
          normalized: normalizedSlug,
        });
      }
    } catch (dbCheckErr) {
      console.warn('Slug check database exception:', dbCheckErr);
    }

    // 4. Slug is free and valid!
    return NextResponse.json({
      available: true,
      valid: true,
      normalized: normalizedSlug,
      isCurrentGift: false,
      message: 'This URL is available!',
    });
  } catch (error: any) {
    return NextResponse.json(
      { available: false, valid: false, reason: error.message || 'Error validating URL slug.' },
      { status: 500 }
    );
  }
}
