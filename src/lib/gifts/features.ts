import type { Gift, GiftSection, SectionType } from '@/types/gift';

export type FeatureCategory =
  | 'Memories'
  | 'Interactive Experiences'
  | 'Personal Messages'
  | 'Celebrations'
  | 'Music and Atmosphere';

export type FeatureStatus = 'active' | 'disabled' | 'available';

export interface GiftFeatureDefinition {
  sectionType: SectionType;
  name: string;
  description: string;
  category: FeatureCategory;
  editorStep: number;
  previewSectionId: string;
  defaultAdded: boolean;
  defaultEnabled: boolean;
  defaultOrder: number;
  supportsOrdering: boolean;
  requiresNonEmptyContent?: boolean;
}

export const FEATURE_CATEGORIES: FeatureCategory[] = [
  'Memories',
  'Interactive Experiences',
  'Personal Messages',
  'Celebrations',
  'Music and Atmosphere',
];

/**
 * Complete registry of all features implemented in the Dear You recipient experience.
 * Keeps creator controls, Live Preview, published recipient view, and offline exports unified.
 */
export const GIFT_FEATURE_CATALOG: GiftFeatureDefinition[] = [
  {
    sectionType: 'gift_box',
    name: 'Surprise Gift Reveal',
    description: 'Interactive wrapped gift box that reveals a surprise message on tap.',
    category: 'Interactive Experiences',
    editorStep: 2,
    previewSectionId: 'gift_box',
    defaultAdded: true,
    defaultEnabled: true,
    defaultOrder: 1,
    supportsOrdering: true,
  },
  {
    sectionType: 'celebration',
    name: 'Birthday Cake & Celebration',
    description: 'Interactive digital candle cake and celebration wishes centerpiece.',
    category: 'Celebrations',
    editorStep: 4,
    previewSectionId: 'celebration',
    defaultAdded: false,
    defaultEnabled: false,
    defaultOrder: 2,
    supportsOrdering: true,
  },
  {
    sectionType: 'memory_wall',
    name: 'Hanging Memory Wall',
    description: 'Decorative pinned & stringed Polaroid wall displaying your photos with tilt angles.',
    category: 'Memories',
    editorStep: 3,
    previewSectionId: 'memory_wall',
    defaultAdded: true,
    defaultEnabled: true,
    defaultOrder: 3,
    supportsOrdering: true,
    requiresNonEmptyContent: true,
  },
  {
    sectionType: 'memories',
    name: 'Memories Photo Gallery',
    description: 'Clean editorial grid of photographs, dates, captions, and fullscreen viewer.',
    category: 'Memories',
    editorStep: 3,
    previewSectionId: 'memories',
    defaultAdded: true,
    defaultEnabled: true,
    defaultOrder: 4,
    supportsOrdering: true,
    requiresNonEmptyContent: true,
  },
  {
    sectionType: 'timeline',
    name: 'Photo & Memory Timeline',
    description: 'Chronological story track of milestones, dates, and optional photos.',
    category: 'Memories',
    editorStep: 4,
    previewSectionId: 'timeline',
    defaultAdded: false,
    defaultEnabled: false,
    defaultOrder: 5,
    supportsOrdering: true,
    requiresNonEmptyContent: true,
  },
  {
    sectionType: 'quiz',
    name: 'Memory Quiz',
    description: 'Interactive multiple-choice trivia questions with instant feedback and score summary.',
    category: 'Interactive Experiences',
    editorStep: 4,
    previewSectionId: 'quiz',
    defaultAdded: false,
    defaultEnabled: false,
    defaultOrder: 6,
    supportsOrdering: true,
    requiresNonEmptyContent: true,
  },
  {
    sectionType: 'scratch_card',
    name: 'Golden Scratch Card',
    description: 'Tactile scratch-off surprise card revealing a hidden message underneath.',
    category: 'Interactive Experiences',
    editorStep: 2,
    previewSectionId: 'scratch_card',
    defaultAdded: false,
    defaultEnabled: false,
    defaultOrder: 7,
    supportsOrdering: true,
  },
  {
    sectionType: 'secret_messages',
    name: 'Secret Messages',
    description: 'Lockable secret note cards that unseal when the recipient taps each reveal clue.',
    category: 'Interactive Experiences',
    editorStep: 4,
    previewSectionId: 'secret_messages',
    defaultAdded: false,
    defaultEnabled: false,
    defaultOrder: 8,
    supportsOrdering: true,
    requiresNonEmptyContent: true,
  },
  {
    sectionType: 'future_wishes',
    name: 'Future Wishes',
    description: 'Carousel of blessings, appreciation notes, and hopes for the days ahead.',
    category: 'Personal Messages',
    editorStep: 4,
    previewSectionId: 'future_wishes',
    defaultAdded: false,
    defaultEnabled: false,
    defaultOrder: 9,
    supportsOrdering: true,
    requiresNonEmptyContent: true,
  },
  {
    sectionType: 'letters',
    name: 'Personal Letters',
    description: 'Heartfelt long-form letters with custom salutations and signed closing lines.',
    category: 'Personal Messages',
    editorStep: 5,
    previewSectionId: 'letters',
    defaultAdded: true,
    defaultEnabled: true,
    defaultOrder: 10,
    supportsOrdering: true,
    requiresNonEmptyContent: true,
  },
  {
    sectionType: 'closing',
    name: 'Final Closing Farewell',
    description: 'Warm final chapter parting words with optional keepsake download & replay.',
    category: 'Celebrations',
    editorStep: 5,
    previewSectionId: 'closing',
    defaultAdded: true,
    defaultEnabled: true,
    defaultOrder: 11,
    supportsOrdering: true,
  },
  {
    sectionType: 'music',
    name: 'Background Music & Player',
    description: 'Continuous looping soundtrack with library tracks, custom uploads, and player bar.',
    category: 'Music and Atmosphere',
    editorStep: 4,
    previewSectionId: 'welcome',
    defaultAdded: true,
    defaultEnabled: true,
    defaultOrder: 12,
    supportsOrdering: false,
  },
];

export const ORDERABLE_SECTION_TYPES: SectionType[] = GIFT_FEATURE_CATALOG.filter(
  (f) => f.supportsOrdering
).map((f) => f.sectionType);

/**
 * Generates clean starter sections for a brand-new gift.
 * Optional interactive modules (Quiz, Secret Messages, Future Wishes, Scratch Card,
 * Timeline, Celebration) are NOT auto-enabled until explicitly added by the creator.
 */
export function createDefaultNewGiftSections(): GiftSection[] {
  return GIFT_FEATURE_CATALOG.map((def, idx) => ({
    id: String(idx + 1),
    section_type: def.sectionType,
    display_order: def.defaultOrder,
    enabled: def.defaultEnabled,
    added: def.defaultAdded,
  }));
}

function hasFeatureContent(gift: Partial<Gift>, sectionType: SectionType): boolean {
  switch (sectionType) {
    case 'memory_wall':
    case 'memories':
      return Array.isArray(gift.memories) && gift.memories.length > 0;
    case 'timeline':
      return Array.isArray(gift.timeline_entries) && gift.timeline_entries.length > 0;
    case 'quiz':
      return Array.isArray(gift.quiz_questions) && gift.quiz_questions.length > 0;
    case 'secret_messages':
      return Array.isArray(gift.secret_messages) && gift.secret_messages.length > 0;
    case 'future_wishes':
      return Array.isArray(gift.wishes) && gift.wishes.length > 0;
    case 'letters':
      return Array.isArray(gift.letters) && gift.letters.length > 0;
    case 'music':
      return (
        gift.music_enabled !== false &&
        gift.music_source !== 'none' &&
        Boolean(gift.music_url || gift.library_track_id || gift.custom_audio_storage_path)
      );
    case 'gift_box':
    case 'celebration':
    case 'scratch_card':
    case 'closing':
    case 'welcome':
    default:
      return true;
  }
}

/**
 * Deterministically normalizes a gift's `sections` configuration while safely
 * migrating legacy gifts that predate explicit feature controls:
 * - If explicit `gift.sections` records exist, honor every record's `enabled`, `added`,
 *   and `display_order`, filling in any newer catalog items as `added: false, enabled: false`.
 * - If `gift.sections` is missing/empty (legacy gifts), deterministically enable only
 *   core sections (`gift_box`, `closing`, `music` if enabled) and features with actual saved content.
 */
export function resolveGiftSections(gift: Partial<Gift>): GiftSection[] {
  const existing = Array.isArray(gift.sections) ? gift.sections : [];
  const hasExplicitConfig = existing.length > 0;
  const existingByType = new Map<SectionType, GiftSection>();

  for (const sec of existing) {
    if (sec && sec.section_type && !existingByType.has(sec.section_type)) {
      existingByType.set(sec.section_type, sec);
    }
  }

  const maxExistingOrder = existing.reduce(
    (max, s) => (typeof s?.display_order === 'number' && s.display_order > max ? s.display_order : max),
    0
  );

  let nextOrderCursor = maxExistingOrder > 0 ? maxExistingOrder : GIFT_FEATURE_CATALOG.length;

  const resolved: GiftSection[] = GIFT_FEATURE_CATALOG.map((def, idx) => {
    const saved = existingByType.get(def.sectionType);

    if (saved) {
      const explicitAdded =
        typeof saved.added === 'boolean'
          ? saved.added
          : Boolean(saved.enabled) ||
            (def.requiresNonEmptyContent ? hasFeatureContent(gift, def.sectionType) : true);

      // Keep music synced with top-level music flags if music section wasn't stored in legacy arrays
      const enabled =
        def.sectionType === 'music' && saved.enabled === undefined
          ? hasFeatureContent(gift, 'music')
          : Boolean(saved.enabled) && explicitAdded;

      return {
        ...saved,
        id: saved.id || String(idx + 1),
        section_type: def.sectionType,
        display_order:
          typeof saved.display_order === 'number' ? saved.display_order : def.defaultOrder,
        enabled,
        added: explicitAdded,
      };
    }

    if (hasExplicitConfig) {
      // Feature did not exist when this gift's sections were saved:
      // except for `music` (whose config lived at top-level), do NOT auto-inject into old cards!
      if (def.sectionType === 'music') {
        const musicActive = hasFeatureContent(gift, 'music');
        return {
          id: String(idx + 1),
          section_type: 'music',
          display_order: def.defaultOrder,
          enabled: musicActive,
          added: musicActive,
        };
      }

      nextOrderCursor += 1;
      return {
        id: String(idx + 1),
        section_type: def.sectionType,
        display_order: nextOrderCursor,
        enabled: false,
        added: false,
      };
    }

    // Legacy fallback (no `sections` saved at all, e.g. original `demo` showcase card):
    const hasContent = hasFeatureContent(gift, def.sectionType);
    const shouldEnableLegacy =
      def.sectionType === 'gift_box' ||
      def.sectionType === 'closing' ||
      (def.sectionType === 'celebration' && (gift.is_demo || hasFeatureContent(gift, 'future_wishes'))) ||
      (def.sectionType === 'scratch_card' && Boolean(gift.scratch_card_hidden_text?.trim())) ||
      hasContent;

    return {
      id: String(idx + 1),
      section_type: def.sectionType,
      display_order: def.defaultOrder,
      enabled: shouldEnableLegacy,
      added: shouldEnableLegacy,
    };
  });

  return resolved.sort((a, b) => a.display_order - b.display_order);
}

/**
 * Returns ONLY the ordered recipient-facing body sections that are BOTH:
 * 1. Explicitly added & enabled (`added !== false && enabled === true`)
 * 2. Backed by non-empty content (never render blank headings or empty cards)
 */
export function getVisibleRecipientSections(gift: Partial<Gift>): SectionType[] {
  const resolved = resolveGiftSections(gift);

  return resolved
    .filter((sec) => {
      if (sec.section_type === 'music' || sec.section_type === 'welcome') return false;
      if (!sec.enabled || sec.added === false) return false;
      return hasFeatureContent(gift, sec.section_type);
    })
    .sort((a, b) => a.display_order - b.display_order)
    .map((sec) => sec.section_type);
}

export function getFeatureStatus(sec?: GiftSection): FeatureStatus {
  if (!sec || sec.added === false) return 'available';
  return sec.enabled ? 'active' : 'disabled';
}
