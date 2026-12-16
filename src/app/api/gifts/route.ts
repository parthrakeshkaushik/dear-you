import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { MOCK_GIFTS } from '@/lib/mock-data';
import { hashPassword, verifyPassword } from '@/lib/auth/password';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveAuthenticatedUserFromRequest, findDisallowedPrivilegedFields } from '@/lib/auth/roles';
import {
  unpackDatabaseGift,
  requireGiftOwnership,
  verifyAudioStoragePathOwnership,
} from '@/lib/gifts/access-control';
import {
  extractPhotoStoragePath,
  verifyPhotoStoragePathOwnership,
  buildCanonicalGiftPhotoUrl,
} from '@/lib/photos/photo-storage-server';
import { isValidUuid, isSafeCustomStoragePath } from '@/lib/security/path-and-url';
import { sanitizeAssetUrl } from '@/lib/security/html-escape.mjs';
import { validateImageDataUriServer } from '@/lib/security/file-security.mjs';
import { validateSlugParam } from '@/lib/security/query-validation';
import { readBoundedJsonBody, MAX_GIFT_SAVE_JSON_BYTES } from '@/lib/security/request-guards';
import { buildSchemaFilteredPayload, runSchemaResilientGiftMutation } from '@/lib/gifts/db-write';
import {
  getPlatformContentLimits,
  countWords,
  getUniquePhotos,
  PlatformContentLimits,
} from '@/lib/config/content-limits';
import { validateSlugFormat, normalizeSlug } from '@/lib/gifts/slug-rules';
import { Gift, MusicSource } from '@/types/gift';
import { getMusicTrackById, DEFAULT_LIBRARY_TRACK } from '@/config/music-library';

export { unpackDatabaseGift, isValidUuid };

const DEMO_CARD_ID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';

/**
 * Validates text content word limits and photo upload limits.
 * Returns an error string if validation fails, or null if valid.
 * Preserves legacy existing card content unless the creator specifically expands it beyond limits.
 */
function validateGiftContentLimits(
  giftData: any,
  existingGift: Gift | undefined,
  limits: PlatformContentLimits
): string | null {
  // 1. Validate Photo Limits (Unique across Memory Wall, Gallery, Timeline, Cover)
  const uniquePhotos = getUniquePhotos(giftData);
  if (uniquePhotos.length > limits.maxPhotos) {
    const prevCount = existingGift ? getUniquePhotos(existingGift).length : 0;
    // If new card OR user added additional photos beyond existing count
    if (!existingGift || uniquePhotos.length > prevCount) {
      return `This card contains ${uniquePhotos.length} unique photos, exceeding the platform limit of ${limits.maxPhotos} photos. Please remove ${uniquePhotos.length - limits.maxPhotos} photo(s) before saving.`;
    }
  }

  // Helper to check a single field
  const checkField = (
    fieldValue: string | undefined | null,
    prevValue: string | undefined | null,
    limitConfig: { maxWords: number; enabled: boolean; label: string }
  ): string | null => {
    if (!limitConfig.enabled || !fieldValue) return null;
    const words = countWords(fieldValue);
    if (words > limitConfig.maxWords) {
      const prevWords = prevValue ? countWords(prevValue) : 0;
      // Allow legacy text only if creator did not expand it further
      if (!existingGift || words > prevWords) {
        return `${limitConfig.label} exceeds the ${limitConfig.maxWords}-word limit (currently ${words} words). Please shorten it.`;
      }
    }
    return null;
  };

  // 2. Validate Card Title (10 words)
  let err = checkField(giftData.title, existingGift?.title, limits.fields.cardTitle);
  if (err) return err;

  // 3. Short Introduction (50 words)
  err = checkField(giftData.introduction, existingGift?.introduction, limits.fields.shortIntroduction);
  if (err) return err;

  // 4. Welcome Message (100 words)
  err = checkField(giftData.welcome_message, existingGift?.welcome_message, limits.fields.welcomeMessage);
  if (err) return err;

  // 5. Special Messages (150 words each)
  err = checkField(giftData.gift_box_message, existingGift?.gift_box_message, limits.fields.specialMessage);
  if (err) return err;

  err = checkField(giftData.scratch_card_hidden_text, existingGift?.scratch_card_hidden_text, limits.fields.specialMessage);
  if (err) return err;

  // 6. Final Closing Message (100 words)
  err = checkField(giftData.closing_message, existingGift?.closing_message, limits.fields.finalClosingMessage);
  if (err) return err;

  // 7. Individual Wishes (50 words each)
  if (Array.isArray(giftData.wishes)) {
    for (let i = 0; i < giftData.wishes.length; i++) {
      const wishText = typeof giftData.wishes[i] === 'string' ? giftData.wishes[i] : giftData.wishes[i]?.wish_text;
      err = checkField(wishText, undefined, limits.fields.individualWish);
      if (err) return `Wish #${i + 1}: ${err}`;
    }
  }

  // 8. Timeline Descriptions (50 words each)
  if (Array.isArray(giftData.timeline_entries)) {
    for (let i = 0; i < giftData.timeline_entries.length; i++) {
      const entry = giftData.timeline_entries[i];
      err = checkField(entry?.description, undefined, limits.fields.timelineDescription);
      if (err) return `Timeline entry "${entry?.title || i + 1}": ${err}`;
    }
  }

  // 9. Trivia Quiz (Question 30 words, Option 15 words)
  if (Array.isArray(giftData.quiz_questions)) {
    for (let i = 0; i < giftData.quiz_questions.length; i++) {
      const q = giftData.quiz_questions[i];
      err = checkField(q?.question, undefined, limits.fields.quizQuestion);
      if (err) return `Quiz Question #${i + 1}: ${err}`;

      if (Array.isArray(q?.options)) {
        for (let j = 0; j < q.options.length; j++) {
          const opt = q.options[j];
          err = checkField(opt?.option_text, undefined, limits.fields.quizAnswer);
          if (err) return `Quiz Question #${i + 1}, Option #${j + 1}: ${err}`;
        }
      }
    }
  }

  // 10. Secret Messages (100 words each)
  if (Array.isArray(giftData.secret_messages)) {
    for (let i = 0; i < giftData.secret_messages.length; i++) {
      const msg = giftData.secret_messages[i];
      err = checkField(msg?.content, undefined, limits.fields.secretMessage);
      if (err) return `Secret message #${i + 1}: ${err}`;
    }
  }

  // 11. Personal Letters (300 words each)
  if (Array.isArray(giftData.letters)) {
    for (let i = 0; i < giftData.letters.length; i++) {
      const letter = giftData.letters[i];
      err = checkField(letter?.content, undefined, limits.fields.personalLetter);
      if (err) return `Letter "${letter?.heading || i + 1}": ${err}`;
    }
  }

  // 12. Memory Captions (30 words each)
  if (Array.isArray(giftData.memories)) {
    for (let i = 0; i < giftData.memories.length; i++) {
      const mem = giftData.memories[i];
      err = checkField(mem?.caption, undefined, limits.fields.memoryCaption);
      if (err) return `Memory photo #${i + 1} caption: ${err}`;
    }
  }

  return null;
}

/**
 * GET /api/gifts
 * Returns ONLY cards genuinely created and owned by the authenticated user.
 * Strictly excludes the public demonstration card and other users' cards.
 * Returns empty array [] for users who have not created any cards yet.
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

    const userId = authUser.authenticated ? authUser.userId || null : null;

    if (!userId) {
      return NextResponse.json(
        { error: 'Unauthorized: Please sign in to view your cards.' },
        { status: 401 }
      );
    }

    const searchId = request.nextUrl.searchParams.get('id');
    const searchSlug = request.nextUrl.searchParams.get('slug');

    if (searchId && !isValidUuid(searchId)) {
      return NextResponse.json(
        { error: 'Invalid gift ID filter format.' },
        { status: 400 }
      );
    }

    let validatedSearchSlug: string | null = null;
    if (searchSlug) {
      const slugCheck = validateSlugParam(searchSlug);
      if (!slugCheck.valid) {
        return NextResponse.json(
          { error: 'Invalid gift slug filter format.' },
          { status: 400 }
        );
      }
      validatedSearchSlug = slugCheck.normalized;
    }

    const supabaseAdmin = createAdminClient();
    const userCards: Gift[] = [];

    // 1. Query Supabase database for cards owned by this authenticated user
    try {
      let query = supabaseAdmin
        .from('gifts')
        .select('*')
        .eq('owner_id', userId)
        .neq('id', DEMO_CARD_ID);

      if (searchId) {
        query = query.eq('id', searchId);
      } else if (validatedSearchSlug) {
        query = query.eq('slug', validatedSearchSlug);
      } else {
        query = query.order('created_at', { ascending: false });
      }

      const { data: dbCards, error: dbErr } = await query;

      if (!dbErr && dbCards && dbCards.length > 0) {
        // Filter out any demo card or deleted card
        for (const rawCard of dbCards) {
          if (
            rawCard.id !== DEMO_CARD_ID &&
            rawCard.slug !== 'demo' &&
            rawCard.slug !== 'demo-gift' &&
            rawCard.is_demo !== true &&
            rawCard.moderation_status !== 'deleted'
          ) {
            userCards.push(unpackDatabaseGift(rawCard));
          }
        }
      }
    } catch (dbQueryErr) {
      console.warn('Database user cards fetch note:', dbQueryErr);
    }

    // 2. Query in-memory repository for newly created/drafted cards in this runtime session
    const memoryUserCards = Object.values(MOCK_GIFTS).filter(
      (g) =>
        g.owner_id === userId &&
        g.id !== DEMO_CARD_ID &&
        g.slug !== 'demo' &&
        g.slug !== 'demo-gift' &&
        g.is_demo !== true &&
        g.moderation_status !== 'deleted' &&
        (!searchId || g.id === searchId) &&
        (!validatedSearchSlug || g.slug === validatedSearchSlug)
    );

    // Merge and deduplicate by card ID
    for (const memCard of memoryUserCards) {
      if (!userCards.some((c) => c.id === memCard.id)) {
        userCards.push(memCard);
      }
    }

    // Strict rule: Demonstration card and sample cards are NEVER returned to user accounts!
    const strictlyFilteredCards = userCards
      .filter(
        (card) =>
          card.id !== DEMO_CARD_ID &&
          card.slug !== 'demo' &&
          card.slug !== 'demo-gift' &&
          card.is_demo !== true
      )
      .map((card) => ({
        ...card,
        has_password: Boolean(card.password_hash),
        password_hash: undefined,
      }));

    if (searchId || searchSlug) {
      if (strictlyFilteredCards.length === 0) {
        return NextResponse.json({ error: 'Card not found or unauthorized' }, { status: 404 });
      }
      return NextResponse.json({ success: true, gift: strictlyFilteredCards[0] });
    }

    return NextResponse.json({
      success: true,
      gifts: strictlyFilteredCards,
      totalCount: strictlyFilteredCards.length,
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

/**
 * POST /api/gifts
 * Creates a new draft or updates an existing draft/card owned by the authenticated creator.
 * Deny-by-default: unauthenticated, suspended, or cross-user update attempts are rejected.
 */
export async function POST(request: NextRequest) {
  try {
    const authUser = await resolveAuthenticatedUserFromRequest(request);
    if (authUser.suspended) {
      return NextResponse.json(
        { error: 'Account suspended. Cannot create or update gifts.' },
        { status: 403 }
      );
    }

    const rawUserId = authUser.authenticated ? authUser.userId || null : null;
    if (!rawUserId) {
      return NextResponse.json(
        { error: 'Unauthorized: Please sign in to create or update gifts.' },
        { status: 401 }
      );
    }

    const userId = rawUserId;
    const validOwnerId = isValidUuid(rawUserId) ? rawUserId : null;
    const boundedBody = await readBoundedJsonBody(request, MAX_GIFT_SAVE_JSON_BYTES);
    if (!boundedBody.ok) return boundedBody.response;
    const body = boundedBody.data;

    // Anti-Mass-Assignment: forbid non-developers from injecting moderation, ownership, demo, or telemetry fields
    const RESTRICTED_GIFT_FIELDS = [
      'moderation_status',
      'moderation_reason',
      'moderated_by',
      'moderated_at',
      'deleted_at',
      'deleted_by',
      'deletion_reason',
      'is_demo',
      'download_count',
      'last_downloaded_at',
      'password_hash',
      'password_version',
    ] as const;
    const injectedGiftFields = findDisallowedPrivilegedFields(body, RESTRICTED_GIFT_FIELDS);
    if (
      injectedGiftFields.length > 0 ||
      (!authUser.isDeveloper && typeof body.owner_id === 'string' && body.owner_id !== userId)
    ) {
      return NextResponse.json(
        { error: 'Forbidden: Protected administrative or ownership fields cannot be modified here.' },
        { status: 403 }
      );
    }
    const {
      draft_id,
      id: existingProvidedId,
      recipient_name,
      title,
      slug: requestedSlug,
      event_type,
      event_date,
      selected_theme,
      theme_config,
      introduction,
      welcome_heading,
      welcome_message,
      welcome_button_text,
      gift_box_message,
      scratch_card_hidden_text,
      closing_message,
      password,
      password_hint,
      expiry_enabled,
      expires_at,
      expiry_timezone,
      expiry_heading,
      expiry_message,
      music_enabled,
      music_source,
      library_track_id,
      custom_audio_storage_path,
      custom_audio_filename,
      audio_duration,
      playback_start_time,
      playback_end_time,
      loop_enabled,
      music_url,
      music_title,
      memory_wall_config,
      sections,
      memories,
      timeline_entries,
      quiz_questions,
      secret_messages,
      letters,
      wishes,
      password_page_config,
      expiry_page_config,
      status,
      is_autosave = false,
    } = body;

    if (
      custom_audio_storage_path &&
      !isSafeCustomStoragePath(custom_audio_storage_path)
    ) {
      return NextResponse.json(
        { error: 'Invalid custom audio storage path.' },
        { status: 400 }
      );
    }

    const targetId = draft_id || existingProvidedId;
    const supabaseAdmin = createAdminClient();

    // Check if updating an existing card/draft and strictly verify ownership
    let existingGift: Gift | undefined = undefined;
    if (targetId) {
      const memMatch = Object.values(MOCK_GIFTS).find((g) => g.id === targetId);
      if (memMatch) {
        const isOwner = Boolean(memMatch.owner_id && memMatch.owner_id === userId);
        if (!isOwner && !authUser.isDeveloper) {
          return NextResponse.json(
            { error: 'Forbidden: You do not own this gift.' },
            { status: 403 }
          );
        }
        existingGift = memMatch;
      } else if (isValidUuid(targetId)) {
        try {
          const { data: dbExisting } = await supabaseAdmin
            .from('gifts')
            .select('*')
            .eq('id', targetId)
            .maybeSingle();

          if (dbExisting) {
            const isOwner = Boolean(dbExisting.owner_id && dbExisting.owner_id === userId);
            if (!isOwner && !authUser.isDeveloper) {
              return NextResponse.json(
                { error: 'Forbidden: You do not own this gift.' },
                { status: 403 }
              );
            }
            existingGift = unpackDatabaseGift(dbExisting);
          }
        } catch (dbLookupErr) {
          console.warn('Lookup existing gift warning:', dbLookupErr);
        }
      }
    }

    // Object-level ownership validation for attached custom audio storage paths
    if (custom_audio_storage_path) {
      const audioOwnership = await verifyAudioStoragePathOwnership(
        custom_audio_storage_path,
        userId,
        authUser.isDeveloper,
        existingGift?.id
      );
      if (!audioOwnership.ok) {
        return NextResponse.json(
          { error: audioOwnership.error },
          { status: audioOwnership.status }
        );
      }
    }

    // Block path traversal, unsafe URL schemes (`javascript:`, `data:image/svg+xml`, `data:text/html`),
    // and forged/oversized/malicious base64 image payloads via server-side magic-byte & malware checks.
    const isInvalidAssetRef = (val: unknown) => {
      if (val === undefined || val === null || val === '') return false;
      if (typeof val !== 'string') return true;
      if (!val.startsWith('data:') && (val.includes('..') || val.includes('\\'))) return true;
      if (!sanitizeAssetUrl(val)) return true;
      if (val.startsWith('data:')) {
        return !validateImageDataUriServer(val).valid;
      }
      return false;
    };
    if (
      isInvalidAssetRef(body.cover_image) ||
      (Array.isArray(memories) &&
        memories.some((m: any) => isInvalidAssetRef(m?.image_url) || isInvalidAssetRef(m?.image_path))) ||
      (Array.isArray(timeline_entries) &&
        timeline_entries.some((t: any) => isInvalidAssetRef(t?.image_path)))
    ) {
      return NextResponse.json(
        { error: 'Invalid or unsafe media asset URL.' },
        { status: 400 }
      );
    }

    // Server-side enforcement of word limits and 15-photo maximum
    const activeLimits = getPlatformContentLimits();
    const validationError = validateGiftContentLimits(body, existingGift, activeLimits);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    // Enforce slug normalization, validation and uniqueness
    const rawSlugCandidate = (
      requestedSlug ||
      existingGift?.slug ||
      `${recipient_name || 'gift'}-surprise`
    ).trim();

    const slugValidation = validateSlugFormat(rawSlugCandidate);
    if (!slugValidation.valid) {
      return NextResponse.json({ error: slugValidation.error }, { status: 400 });
    }

    const finalSlug = slugValidation.normalized;

    // Check slug collision in memory
    const existingMemGift =
      MOCK_GIFTS[finalSlug] ||
      Object.values(MOCK_GIFTS).find((g) => g.slug === finalSlug);
    if (existingMemGift && existingMemGift.id !== targetId) {
      return NextResponse.json(
        { error: 'This custom URL slug is already taken. Please choose a different URL slug.' },
        { status: 409 }
      );
    }

    // Check slug collision in database
    try {
      const { data: dbCollision } = await supabaseAdmin
        .from('gifts')
        .select('id')
        .eq('slug', finalSlug)
        .maybeSingle();

      if (dbCollision && dbCollision.id !== targetId) {
        return NextResponse.json(
          { error: 'This custom URL slug is already taken. Please choose a different URL slug.' },
          { status: 409 }
        );
      }
    } catch (colErr) {
      console.warn('Slug collision check warning:', colErr);
    }

    // Object-level ownership validation for attached custom photo storage paths
    const photoRefsToVerify: Array<string | undefined | null> = [
      typeof body.cover_image === 'string' ? body.cover_image : undefined,
      ...(Array.isArray(memories)
        ? memories.flatMap((m: any) => [m?.image_path, m?.image_url])
        : []),
      ...(Array.isArray(timeline_entries)
        ? timeline_entries.map((t: any) => t?.image_path)
        : []),
    ];
    for (const ref of photoRefsToVerify) {
      const photoPath = extractPhotoStoragePath(ref);
      if (photoPath) {
        const photoOwnership = await verifyPhotoStoragePathOwnership(
          photoPath,
          userId,
          authUser.isDeveloper,
          existingGift?.id
        );
        if (!photoOwnership.ok) {
          return NextResponse.json(
            { error: photoOwnership.error },
            { status: photoOwnership.status }
          );
        }
      }
    }

    // Generate fresh RFC4122 UUID if not provided or if legacy non-UUID format
    const finalId = targetId && isValidUuid(targetId) ? targetId : crypto.randomUUID();

    // Prevent password hint from exposing the plaintext password itself
    const normalizedIncomingHint =
      password_hint === undefined
        ? existingGift?.password_hint
        : typeof password_hint === 'string' && password_hint.trim().length > 0
        ? password_hint.trim()
        : undefined;

    if (
      password &&
      typeof password === 'string' &&
      password.trim().length > 0 &&
      normalizedIncomingHint &&
      normalizedIncomingHint.toLowerCase() === password.trim().toLowerCase()
    ) {
      return NextResponse.json(
        { error: 'Password hint cannot be identical to the access password.' },
        { status: 400 }
      );
    }

    // Hash password only when a non-empty password is provided and actually changed
    let passwordHash: string | undefined = existingGift?.password_hash;
    let passwordVersion = existingGift?.password_version || 1;

    if (password && typeof password === 'string' && password.trim().length > 0) {
      const cleanPassword = password.trim();
      let unchanged = false;
      if (existingGift?.password_hash) {
        unchanged = await verifyPassword(cleanPassword, existingGift.password_hash);
      }
      if (!unchanged) {
        passwordHash = await hashPassword(cleanPassword);
        if (existingGift?.password_hash) {
          passwordVersion = (existingGift.password_version || 1) + 1;
        }
      }
    }

    const finalPasswordPageConfig =
      password_page_config || theme_config?.password_page || existingGift?.password_page_config;
    const finalExpiryPageConfig =
      expiry_page_config || theme_config?.expiry_page || existingGift?.expiry_page_config;

    // Resolve Per-Gift Independent Background Music Configuration
    let resolvedMusicSource: MusicSource =
      music_source ||
      existingGift?.music_source ||
      (music_url ? 'library' : 'none');

    let resolvedMusicEnabled =
      typeof music_enabled === 'boolean'
        ? music_enabled
        : typeof existingGift?.music_enabled === 'boolean'
        ? existingGift.music_enabled
        : resolvedMusicSource !== 'none';

    if (resolvedMusicSource === 'none') {
      resolvedMusicEnabled = false;
    }

    let resolvedLibraryTrackId: string | undefined =
      library_track_id || existingGift?.library_track_id;
    let resolvedCustomStoragePath: string | undefined =
      custom_audio_storage_path || existingGift?.custom_audio_storage_path;
    let resolvedCustomFilename: string | undefined =
      custom_audio_filename || existingGift?.custom_audio_filename;
    let resolvedAudioDuration: number | undefined =
      audio_duration || existingGift?.audio_duration;
    let resolvedStartTime: number =
      typeof playback_start_time === 'number'
        ? playback_start_time
        : existingGift?.playback_start_time || 0;
    let resolvedEndTime: number | undefined =
      typeof playback_end_time === 'number'
        ? playback_end_time
        : existingGift?.playback_end_time;
    let resolvedLoopEnabled =
      typeof loop_enabled === 'boolean'
        ? loop_enabled
        : existingGift?.loop_enabled ?? true;

    let finalMusicUrl: string | undefined = undefined;
    let finalMusicTitle: string | undefined = undefined;

    if (resolvedMusicEnabled && resolvedMusicSource !== 'none') {
      if (resolvedMusicSource === 'upload') {
        if (
          typeof music_url === 'string' &&
          music_url.startsWith('/api/gifts/') &&
          !music_url.startsWith(`/api/gifts/${finalSlug}/`) &&
          !music_url.startsWith(`/api/gifts/${finalId}/`) &&
          !authUser.isDeveloper
        ) {
          return NextResponse.json(
            { error: 'Forbidden: Cannot reference audio belonging to another gift.' },
            { status: 403 }
          );
        }
        finalMusicUrl = resolvedCustomStoragePath
          ? `/api/gifts/${finalSlug}/audio`
          : music_url;
        finalMusicTitle =
          resolvedCustomFilename || music_title || 'Personal Custom Audio';
      } else {
        // Library Track
        resolvedMusicSource = 'library';
        const libTrack =
          getMusicTrackById(resolvedLibraryTrackId) || DEFAULT_LIBRARY_TRACK;
        resolvedLibraryTrackId = libTrack.id;
        finalMusicUrl = libTrack.audio_url || '/audio/gentle-moments.mp3';
        finalMusicTitle = libTrack.title;
        if (!resolvedAudioDuration) {
          resolvedAudioDuration = libTrack.duration;
        }
      }
    } else {
      resolvedMusicSource = 'none';
      resolvedMusicEnabled = false;
      finalMusicUrl = undefined;
      finalMusicTitle = undefined;
    }

    const preservedOwnerId = existingGift?.owner_id || userId;
    const preservedDbOwnerId = existingGift
      ? isValidUuid(existingGift.owner_id)
        ? existingGift.owner_id
        : null
      : validOwnerId;

    const canonicalizePhotoRef = (val: unknown): any => {
      if (typeof val !== 'string') return val;
      const photoPath = extractPhotoStoragePath(val);
      return photoPath ? buildCanonicalGiftPhotoUrl(finalId, photoPath) : val;
    };

    const canonicalCoverImage =
      body.cover_image !== undefined
        ? canonicalizePhotoRef(body.cover_image)
        : existingGift?.cover_image;
    const canonicalMemories = Array.isArray(memories)
      ? memories.map((m: any) => ({
          ...m,
          ...(m?.image_path !== undefined ? { image_path: canonicalizePhotoRef(m.image_path) } : {}),
          ...(m?.image_url !== undefined ? { image_url: canonicalizePhotoRef(m.image_url) } : {}),
        }))
      : existingGift?.memories || [];
    const canonicalTimelineEntries = Array.isArray(timeline_entries)
      ? timeline_entries.map((t: any) => ({
          ...t,
          ...(t?.image_path !== undefined ? { image_path: canonicalizePhotoRef(t.image_path) } : {}),
        }))
      : existingGift?.timeline_entries || [];

    const finalThemeConfig = {
      ...(theme_config || existingGift?.theme_config || {}),
      password_version: passwordVersion,
      ...(finalPasswordPageConfig ? { password_page: finalPasswordPageConfig } : {}),
      ...(finalExpiryPageConfig ? { expiry_page: finalExpiryPageConfig } : {}),
      music: {
        enabled: resolvedMusicEnabled,
        source: resolvedMusicSource,
        library_track_id: resolvedLibraryTrackId,
        custom_audio_storage_path: resolvedCustomStoragePath,
        custom_audio_filename: resolvedCustomFilename,
        duration: resolvedAudioDuration,
        start_time: resolvedStartTime,
        end_time: resolvedEndTime,
        loop: resolvedLoopEnabled,
        url: finalMusicUrl,
        title: finalMusicTitle,
      },
      sections: sections || existingGift?.sections || [],
      memories: canonicalMemories,
      timeline_entries: canonicalTimelineEntries,
      quiz_questions: quiz_questions || existingGift?.quiz_questions || [],
      secret_messages: secret_messages || existingGift?.secret_messages || [],
      letters: letters || existingGift?.letters || [],
      wishes: wishes || existingGift?.wishes || [],
    };

    // Invariant: autosave pings and partial updates must never accidentally demote an already-published gift
    const requestedOrExistingStatus =
      status !== undefined ? status : existingGift?.status ?? 'published';
    const normalizedRequestedStatus: Gift['status'] =
      requestedOrExistingStatus === 'draft' ||
      requestedOrExistingStatus === 'archived' ||
      requestedOrExistingStatus === 'published'
        ? requestedOrExistingStatus
        : existingGift?.status || 'published';
    const resolvedStatus: Gift['status'] =
      is_autosave && existingGift?.status === 'published'
        ? 'published'
        : normalizedRequestedStatus;

    const resolvedRecipientName =
      recipient_name !== undefined
        ? (String(recipient_name) || 'Dear Someone').trim()
        : existingGift?.recipient_name || 'Dear Someone';
    const resolvedTitle =
      title !== undefined
        ? String(title).trim() ||
          (resolvedRecipientName ? `A Special Surprise for ${resolvedRecipientName}` : 'Untitled Card')
        : existingGift?.title ||
          (resolvedRecipientName ? `A Special Surprise for ${resolvedRecipientName}` : 'Untitled Card');
    const resolvedExpiryEnabled =
      expiry_enabled !== undefined ? !!expiry_enabled : Boolean(existingGift?.expiry_enabled);
    const resolvedExpiresAt = resolvedExpiryEnabled
      ? expires_at !== undefined
        ? expires_at
        : existingGift?.expires_at || null
      : null;

    const savedGift: Gift = {
      ...(existingGift || {}),
      id: finalId,
      owner_id: preservedOwnerId,
      recipient_name: resolvedRecipientName,
      title: resolvedTitle,
      slug: finalSlug,
      event_type: event_type ?? existingGift?.event_type ?? 'Birthday',
      event_date: event_date !== undefined ? event_date : existingGift?.event_date,
      selected_theme: selected_theme ?? existingGift?.selected_theme ?? 'dreamy',
      cover_image: canonicalCoverImage,
      theme_config: finalThemeConfig,
      password_page_config: finalPasswordPageConfig,
      expiry_page_config: finalExpiryPageConfig,
      status: resolvedStatus,
      introduction: introduction !== undefined ? introduction : existingGift?.introduction,
      welcome_heading: welcome_heading !== undefined ? welcome_heading : existingGift?.welcome_heading,
      welcome_message: welcome_message !== undefined ? welcome_message : existingGift?.welcome_message,
      welcome_button_text:
        welcome_button_text !== undefined ? welcome_button_text : existingGift?.welcome_button_text,
      gift_box_message: gift_box_message !== undefined ? gift_box_message : existingGift?.gift_box_message,
      scratch_card_hidden_text:
        scratch_card_hidden_text !== undefined
          ? scratch_card_hidden_text
          : existingGift?.scratch_card_hidden_text,
      closing_message: closing_message !== undefined ? closing_message : existingGift?.closing_message,
      password_hash: passwordHash,
      password_hint: normalizedIncomingHint,
      password_version: passwordVersion,
      is_demo: Boolean(existingGift?.is_demo),
      expiry_enabled: resolvedExpiryEnabled,
      expires_at: resolvedExpiresAt,
      expiry_timezone: expiry_timezone ?? existingGift?.expiry_timezone ?? 'Asia/Kolkata',
      expiry_heading: expiry_heading !== undefined ? expiry_heading : existingGift?.expiry_heading,
      expiry_message: expiry_message !== undefined ? expiry_message : existingGift?.expiry_message,
      music_enabled: resolvedMusicEnabled,
      music_source: resolvedMusicSource,
      library_track_id: resolvedLibraryTrackId,
      custom_audio_storage_path: resolvedCustomStoragePath,
      custom_audio_filename: resolvedCustomFilename,
      audio_duration: resolvedAudioDuration,
      playback_start_time: resolvedStartTime,
      playback_end_time: resolvedEndTime,
      loop_enabled: resolvedLoopEnabled,
      music_url: finalMusicUrl,
      music_title: finalMusicTitle,
      memory_wall_config: memory_wall_config !== undefined ? memory_wall_config : existingGift?.memory_wall_config,
      sections: sections || existingGift?.sections || [],
      memories: canonicalMemories,
      timeline_entries: canonicalTimelineEntries,
      quiz_questions: quiz_questions || existingGift?.quiz_questions || [],
      secret_messages: secret_messages || existingGift?.secret_messages || [],
      letters: letters || existingGift?.letters || [],
      wishes: wishes || existingGift?.wishes || [],
      created_at: existingGift?.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
      published_at:
        resolvedStatus === 'published'
          ? existingGift?.published_at || new Date().toISOString()
          : null,
    };

    // Clean up old slug key if slug has been modified
    if (existingGift?.slug && existingGift.slug !== finalSlug) {
      delete MOCK_GIFTS[existingGift.slug];
    }

    // Store in memory repository
    MOCK_GIFTS[finalSlug] = savedGift;

    // Persist to Supabase Database (schema-resilient + fail-closed on real write errors)
    const isSupabaseConfigured = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
        process.env.SUPABASE_SERVICE_ROLE_KEY &&
        !process.env.NEXT_PUBLIC_SUPABASE_URL.includes('placeholder') &&
        !process.env.SUPABASE_SERVICE_ROLE_KEY.includes('placeholder')
    );

    try {
      const payload: Record<string, any> = {
        id: finalId,
        owner_id: preservedDbOwnerId,
        recipient_name: savedGift.recipient_name,
        title: savedGift.title,
        slug: savedGift.slug,
        event_type: savedGift.event_type,
        event_date: savedGift.event_date || null,
        selected_theme: savedGift.selected_theme || 'dreamy',
        theme_config: finalThemeConfig,
        welcome_heading: savedGift.welcome_heading || null,
        welcome_message: savedGift.welcome_message || null,
        welcome_button_text: savedGift.welcome_button_text || null,
        closing_message: savedGift.closing_message || null,
        expiry_heading: savedGift.expiry_heading || null,
        expiry_message: savedGift.expiry_message || null,
        scratch_card_hidden_text: savedGift.scratch_card_hidden_text || null,
        gift_box_message: savedGift.gift_box_message || null,
        cover_image: savedGift.cover_image || null,
        introduction: savedGift.introduction || null,
        music_url: savedGift.music_url || null,
        music_title: savedGift.music_title || null,
        memory_wall_config: savedGift.memory_wall_config || null,
        status: savedGift.status || 'draft',
        password_hash: savedGift.password_hash || null,
        password_hint: savedGift.password_hint || null,
        password_version: savedGift.password_version || 1,
        expiry_enabled: !!savedGift.expiry_enabled,
        expires_at: savedGift.expiry_enabled ? savedGift.expires_at : null,
        expiry_timezone: savedGift.expiry_timezone || 'Asia/Kolkata',
        published_at: savedGift.published_at || null,
        created_at: savedGift.created_at || new Date().toISOString(),
        updated_at: savedGift.updated_at || new Date().toISOString(),
      };

      // Check whether this card already exists in Supabase
      let isExistingInDb = false;
      if (isValidUuid(finalId)) {
        const { data: checkRow } = await supabaseAdmin
          .from('gifts')
          .select('id')
          .eq('id', finalId)
          .maybeSingle();
        if (checkRow?.id) {
          isExistingInDb = true;
        }
      }

      const mutationResult = await runSchemaResilientGiftMutation(async (stripped) => {
        const filteredPayload = buildSchemaFilteredPayload(payload, stripped);
        if (isExistingInDb) {
          let updateQuery = supabaseAdmin
            .from('gifts')
            .update(filteredPayload)
            .eq('id', finalId);

          if (!authUser.isDeveloper) {
            updateQuery = updateQuery.eq('owner_id', preservedDbOwnerId || userId);
          }

          return await updateQuery.select('id, slug, status').maybeSingle();
        }
        return await supabaseAdmin
          .from('gifts')
          .insert(filteredPayload)
          .select('id, slug, status')
          .maybeSingle();
      });

      if (mutationResult.error) {
        const dbError = mutationResult.error;
        if (dbError.code === '23505') {
          if (!existingGift) delete MOCK_GIFTS[finalSlug];
          return NextResponse.json(
            { error: 'This custom URL slug is already taken. Please choose a different URL slug.' },
            { status: 409 }
          );
        }

        // Allow synthetic non-auth.users UUID fixtures in local non-Vercel test runs only
        const isLocalMockFk =
          process.env.VERCEL !== '1' &&
          dbError.code === '23503' &&
          String(dbError.message || '').includes('gifts_owner_id_fkey');

        if (!isLocalMockFk && isSupabaseConfigured) {
          console.error('Critical DB gift save error:', dbError.message);
          if (!existingGift) delete MOCK_GIFTS[finalSlug];
          return NextResponse.json(
            {
              success: false,
              error: 'Failed to save your gift to the database. Please try again.',
            },
            { status: 500 }
          );
        }
      }
    } catch (dbErr: any) {
      if (dbErr?.code === '23505') {
        if (!existingGift) delete MOCK_GIFTS[finalSlug];
        return NextResponse.json(
          { error: 'This custom URL slug is already taken. Please choose a different URL slug.' },
          { status: 409 }
        );
      }
      console.error('Database save exception:', dbErr?.message || dbErr);
      if (isSupabaseConfigured && process.env.VERCEL === '1') {
        if (!existingGift) delete MOCK_GIFTS[finalSlug];
        return NextResponse.json(
          {
            success: false,
            error: 'Unable to persist gift to database. Please try again.',
          },
          { status: 500 }
        );
      }
    }

    try {
      revalidatePath(`/g/${finalSlug}`);
      if (existingGift?.slug && existingGift.slug !== finalSlug) {
        revalidatePath(`/g/${existingGift.slug}`);
      }
      revalidatePath('/admin/gifts');
    } catch {}

    return NextResponse.json({
      success: true,
      gift: {
        ...savedGift,
        has_password: Boolean(savedGift.password_hash),
        password_hash: undefined,
      },
      draft_id: finalId,
      url: `/g/${finalSlug}`,
    });
  } catch (error: any) {
    console.error('Save gift error:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

/**
 * PATCH /api/gifts
 * Partial metadata, publish/draft toggle, or creator pause/resume update.
 * Enforces strict ownership and prevents creators from overriding moderator locks.
 */
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();
    const { id, title, recipient_name, status, moderation_status } = body;
    if (!id) {
      return NextResponse.json({ error: 'Card ID is required' }, { status: 400 });
    }

    const ownership = await requireGiftOwnership(request, id);
    if (!ownership.ok) {
      return NextResponse.json({ error: ownership.error }, { status: ownership.status });
    }

    if (
      status !== undefined &&
      status !== 'draft' &&
      status !== 'published' &&
      status !== 'archived'
    ) {
      return NextResponse.json({ error: 'Invalid gift status.' }, { status: 400 });
    }

    if (
      moderation_status !== undefined &&
      moderation_status !== 'active' &&
      moderation_status !== 'paused'
    ) {
      return NextResponse.json(
        { error: 'Creators can only toggle between active and paused visibility.' },
        { status: 403 }
      );
    }

    if (
      moderation_status === 'active' &&
      ownership.gift.moderation_status === 'unpublished' &&
      !ownership.user.isDeveloper
    ) {
      return NextResponse.json(
        { error: 'Forbidden: Platform-moderated gifts cannot be self-resumed.' },
        { status: 403 }
      );
    }

    if (title !== undefined) {
      const activeLimits = getPlatformContentLimits();
      if (activeLimits.fields.cardTitle.enabled && countWords(title) > activeLimits.fields.cardTitle.maxWords) {
        return NextResponse.json(
          { error: `Card title exceeds the ${activeLimits.fields.cardTitle.maxWords}-word limit.` },
          { status: 400 }
        );
      }
    }

    const updatedGift = { ...ownership.gift };
    if (title !== undefined) updatedGift.title = title.trim();
    if (recipient_name !== undefined) updatedGift.recipient_name = recipient_name.trim();
    if (status !== undefined) {
      updatedGift.status = status;
      updatedGift.published_at =
        status === 'published'
          ? ownership.gift.published_at || new Date().toISOString()
          : null;
    }
    if (moderation_status !== undefined) {
      updatedGift.moderation_status = moderation_status;
    }
    updatedGift.updated_at = new Date().toISOString();

    if (MOCK_GIFTS[updatedGift.slug]) {
      MOCK_GIFTS[updatedGift.slug] = updatedGift;
    }

    if (isValidUuid(id)) {
      const supabaseAdmin = createAdminClient();
      const updates: Record<string, any> = { updated_at: updatedGift.updated_at };
      if (title !== undefined) updates.title = title.trim();
      if (recipient_name !== undefined) updates.recipient_name = recipient_name.trim();
      if (status !== undefined) {
        updates.status = status;
        updates.published_at = updatedGift.published_at;
      }
      if (moderation_status !== undefined) {
        updates.moderation_status = moderation_status;
      }

      let query = supabaseAdmin.from('gifts').update(updates).eq('id', id);
      if (!ownership.user.isDeveloper) {
        query = query.eq('owner_id', ownership.user.userId);
      }
      const { error: updateErr } = await query;
      if (updateErr) {
        return NextResponse.json(
          { error: 'Failed to update gift status in database.' },
          { status: 500 }
        );
      }
    }

    try {
      revalidatePath(`/g/${updatedGift.slug}`);
      revalidatePath('/admin/gifts');
    } catch {}

    return NextResponse.json({
      success: true,
      gift: {
        ...updatedGift,
        has_password: Boolean(updatedGift.password_hash),
        password_hash: undefined,
      },
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

/**
 * DELETE /api/gifts
 * Deletes a draft or card owned by the authenticated user.
 */
export async function DELETE(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const { id, confirm } = body;
    if (!id) {
      return NextResponse.json({ error: 'Card ID is required' }, { status: 400 });
    }

    const ownership = await requireGiftOwnership(request, id);
    if (!ownership.ok) {
      return NextResponse.json({ error: ownership.error }, { status: ownership.status });
    }

    if (confirm !== true) {
      return NextResponse.json(
        { error: 'Explicit confirmation (confirm: true) is required to delete a gift.' },
        { status: 400 }
      );
    }

    for (const [slug, gift] of Object.entries(MOCK_GIFTS)) {
      if (gift.id === id) {
        delete MOCK_GIFTS[slug];
      }
    }

    if (isValidUuid(id)) {
      try {
        const supabaseAdmin = createAdminClient();
        let query = supabaseAdmin.from('gifts').delete().eq('id', id);
        if (!ownership.user.isDeveloper) {
          query = query.eq('owner_id', ownership.user.userId);
        }
        await query;
      } catch (err) {
        console.warn('DB delete note:', err);
      }
    }

    return NextResponse.json({ success: true, message: 'Card deleted successfully' });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
