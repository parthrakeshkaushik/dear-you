import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MOCK_GIFTS } from '@/lib/mock-data';
import { createAdminClient } from '@/lib/supabase/admin';
import { getPlatformContentLimits, countWords } from '@/lib/config/content-limits';
import { requireGiftOwnership } from '@/lib/gifts/access-control';
import {
  isValidUuid,
  isSafeCustomStoragePath,
  resolveSafePublicFilePath,
} from '@/lib/security/path-and-url';
import { resolveIsolatedStorageFilePath } from '@/lib/security/isolated-storage.mjs';
import { buildSchemaFilteredPayload, runSchemaResilientGiftMutation } from '@/lib/gifts/db-write';
import { Gift } from '@/types/gift';

export async function POST(
  request: NextRequest,
  { params }: { params: { slug: string } }
) {
  try {
    const { slug } = params;
    const ownership = await requireGiftOwnership(request, slug, { allowDemoDuplicate: true });
    if (!ownership.ok) {
      return NextResponse.json({ error: ownership.error }, { status: ownership.status });
    }

    const body = await request.json().catch(() => ({}));
    const {
      new_title,
      new_recipient_name,
      new_slug,
      expiry_enabled = false,
      expires_at = null,
    } = body;

    if (new_title) {
      const limits = getPlatformContentLimits();
      if (limits.fields.cardTitle.enabled && countWords(new_title) > limits.fields.cardTitle.maxWords) {
        return NextResponse.json(
          { error: `New title exceeds the ${limits.fields.cardTitle.maxWords}-word limit.` },
          { status: 400 }
        );
      }
    }

    const sourceGift = ownership.gift;

    const newId = crypto.randomUUID();
    const generatedSlug =
      new_slug?.trim() ||
      `${sourceGift.slug}-copy-${crypto.randomInt(1000, 10000)}`;

    const nowIso = new Date().toISOString();

    // Independent audio handling for duplicated gifts (never share mutable storage paths)
    let duplicateCustomAudioPath: string | undefined = undefined;
    if (
      sourceGift.custom_audio_storage_path &&
      sourceGift.music_source === 'upload' &&
      isSafeCustomStoragePath(sourceGift.custom_audio_storage_path)
    ) {
      const ext = sourceGift.custom_audio_storage_path.split('.').pop() || 'mp3';
      const newPath = `gift-audio/${newId}/copy-${Date.now()}.${ext}`;
      let copied = false;

      try {
        const supabaseAdmin = createAdminClient();
        const { error: copyErr } = await supabaseAdmin.storage
          .from('gifts')
          .copy(sourceGift.custom_audio_storage_path, newPath);
        if (!copyErr) {
          duplicateCustomAudioPath = newPath;
          copied = true;
        }
      } catch (copyErr) {
        console.warn('Storage copy note during duplication:', copyErr);
      }

      if (!copied) {
        const sourceIsolated = resolveIsolatedStorageFilePath(
          sourceGift.custom_audio_storage_path
        );
        const legacyRel = sourceGift.custom_audio_storage_path.replace('gift-audio/', '');
        const sourceLegacy = resolveSafePublicFilePath(legacyRel, 'uploads/audio');
        const sourceLocalPath =
          sourceIsolated && fs.existsSync(sourceIsolated) ? sourceIsolated : sourceLegacy;
        const destLocalPath = resolveIsolatedStorageFilePath(newPath);
        if (sourceLocalPath && destLocalPath && fs.existsSync(sourceLocalPath)) {
          try {
            fs.mkdirSync(path.dirname(destLocalPath), { recursive: true });
            fs.copyFileSync(sourceLocalPath, destLocalPath);
            duplicateCustomAudioPath = newPath;
          } catch (localCopyErr) {
            console.warn('Local fallback audio copy note:', localCopyErr);
          }
        }
      }
    }

    const resolvedDuplicateMusicSource =
      sourceGift.music_source === 'upload' && !duplicateCustomAudioPath
        ? 'none'
        : sourceGift.music_source || (sourceGift.music_url ? 'library' : 'none');

    const resolvedDuplicateMusicUrl =
      resolvedDuplicateMusicSource === 'none'
        ? undefined
        : resolvedDuplicateMusicSource === 'upload'
          ? `/api/gifts/${generatedSlug}/audio`
          : sourceGift.music_url;

    // Deep clone arrays with new independent IDs
    const clonedMemories = sourceGift.memories
      ? sourceGift.memories.map((m) => ({
          ...m,
          id: crypto.randomUUID(),
          gift_id: newId,
        }))
      : [];

    const clonedSections = sourceGift.sections
      ? sourceGift.sections.map((s) => ({
          ...s,
          id: crypto.randomUUID(),
          gift_id: newId,
        }))
      : [];

    const clonedTimeline = sourceGift.timeline_entries
      ? sourceGift.timeline_entries.map((t) => ({
          ...t,
          id: crypto.randomUUID(),
          gift_id: newId,
        }))
      : [];

    const clonedQuiz = sourceGift.quiz_questions
      ? sourceGift.quiz_questions.map((q) => ({
          ...q,
          id: crypto.randomUUID(),
          gift_id: newId,
          options: q.options.map((o) => ({
            ...o,
            id: crypto.randomUUID(),
          })),
        }))
      : [];

    const clonedLetters = sourceGift.letters
      ? sourceGift.letters.map((l) => ({
          ...l,
          id: crypto.randomUUID(),
          gift_id: newId,
        }))
      : [];

    const clonedWishes = sourceGift.wishes
      ? sourceGift.wishes.map((w) => ({
          ...w,
          id: crypto.randomUUID(),
          gift_id: newId,
        }))
      : [];

    const clonedSecrets = sourceGift.secret_messages
      ? sourceGift.secret_messages.map((s) => ({
          ...s,
          id: crypto.randomUUID(),
          gift_id: newId,
        }))
      : [];

    const duplicatedGift: Gift = {
      ...sourceGift,
      id: newId,
      owner_id: ownership.user.userId,
      slug: generatedSlug,
      title: new_title?.trim() || `${sourceGift.title} (Copy)`,
      recipient_name: new_recipient_name?.trim() || sourceGift.recipient_name,
      status: 'draft', // Duplicates start as Draft per requirements
      is_demo: false,
      moderation_status: 'active',
      password_hash: undefined,
      source_gift_id: sourceGift.id,
      download_count: 0,
      last_downloaded_at: undefined,
      republished_at: undefined,
      expiry_enabled: Boolean(expiry_enabled),
      expires_at: expiry_enabled ? expires_at : null,
      music_enabled:
        resolvedDuplicateMusicSource === 'none'
          ? false
          : sourceGift.music_enabled ?? true,
      music_source: resolvedDuplicateMusicSource,
      library_track_id: sourceGift.library_track_id,
      custom_audio_storage_path: duplicateCustomAudioPath,
      custom_audio_filename: duplicateCustomAudioPath ? sourceGift.custom_audio_filename : undefined,
      audio_duration: sourceGift.audio_duration,
      playback_start_time: sourceGift.playback_start_time ?? 0,
      playback_end_time: sourceGift.playback_end_time,
      loop_enabled: sourceGift.loop_enabled ?? true,
      music_url: resolvedDuplicateMusicUrl,
      music_title: sourceGift.music_title,
      memories: clonedMemories,
      sections: clonedSections,
      timeline_entries: clonedTimeline,
      quiz_questions: clonedQuiz,
      letters: clonedLetters,
      wishes: clonedWishes,
      secret_messages: clonedSecrets,
      created_at: nowIso,
      updated_at: nowIso,
    };

    // Store in-memory
    MOCK_GIFTS[generatedSlug] = duplicatedGift;

    // Persist to Supabase if available
    try {
      const supabaseAdmin = createAdminClient();
      const validOwnerUuid = isValidUuid(ownership.user.userId) ? ownership.user.userId : null;
      const duplicateInsertPayload = {
        id: duplicatedGift.id,
        owner_id: validOwnerUuid,
        recipient_name: duplicatedGift.recipient_name,
        title: duplicatedGift.title,
        slug: duplicatedGift.slug,
        event_type: duplicatedGift.event_type,
        event_date: duplicatedGift.event_date || null,
        selected_theme: duplicatedGift.selected_theme || 'dreamy',
        theme_config: {
          ...(duplicatedGift.theme_config || {}),
          music: {
            enabled: duplicatedGift.music_enabled,
            source: duplicatedGift.music_source,
            library_track_id: duplicatedGift.library_track_id,
            custom_audio_storage_path: duplicatedGift.custom_audio_storage_path,
            custom_audio_filename: duplicatedGift.custom_audio_filename,
            duration: duplicatedGift.audio_duration,
            start_time: duplicatedGift.playback_start_time,
            end_time: duplicatedGift.playback_end_time,
            loop: duplicatedGift.loop_enabled,
            url: duplicatedGift.music_url,
            title: duplicatedGift.music_title,
          },
          sections: clonedSections,
          memories: clonedMemories,
          timeline_entries: clonedTimeline,
          quiz_questions: clonedQuiz,
          letters: clonedLetters,
          wishes: clonedWishes,
          secret_messages: clonedSecrets,
        },
        status: 'draft',
        source_gift_id: isValidUuid(sourceGift.id) ? sourceGift.id : null,
        expiry_enabled: duplicatedGift.expiry_enabled,
        expires_at: duplicatedGift.expires_at,
        expiry_timezone: duplicatedGift.expiry_timezone || 'Asia/Kolkata',
        welcome_heading: duplicatedGift.welcome_heading || null,
        welcome_message: duplicatedGift.welcome_message || null,
        gift_box_message: duplicatedGift.gift_box_message || null,
        scratch_card_hidden_text: duplicatedGift.scratch_card_hidden_text || null,
        closing_message: duplicatedGift.closing_message || null,
        music_url: duplicatedGift.music_url || null,
        music_title: duplicatedGift.music_title || null,
      };
      await runSchemaResilientGiftMutation(async (stripped) =>
        await supabaseAdmin
          .from('gifts')
          .insert(buildSchemaFilteredPayload(duplicateInsertPayload, stripped))
      );

      // Audit Log
      await supabaseAdmin.from('developer_audit_logs').insert({
        developer_id: validOwnerUuid,
        developer_email: ownership.user.email || 'creator@duplicate',
        action_type: 'gift_duplicated',
        target_gift_id: duplicatedGift.id,
        target_gift_title: duplicatedGift.title,
        details: {
          source_gift_id: sourceGift.id,
          source_gift_title: sourceGift.title,
          new_slug: duplicatedGift.slug,
        },
        ip_address: request.headers.get('x-forwarded-for') || '127.0.0.1',
      });
    } catch (dbErr) {
      console.warn('Database duplicate persistence note:', dbErr);
    }

    return NextResponse.json({
      success: true,
      message: `Gift duplicated successfully as "${duplicatedGift.title}" (Draft).`,
      duplicatedGift: { ...duplicatedGift, password_hash: undefined },
      redirect: `/admin/create?edit=${duplicatedGift.id}`,
    });
  } catch (error: any) {
    console.error('Duplicate gift error:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to duplicate gift.' },
      { status: 500 }
    );
  }
}
