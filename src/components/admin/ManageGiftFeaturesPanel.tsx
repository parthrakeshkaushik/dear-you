'use client';

import React, { useState } from 'react';
import {
  Gift as GiftIcon,
  Cake,
  Image as ImageIcon,
  Images,
  Clock,
  HelpCircle,
  Sparkles,
  Lock,
  Star,
  FileText,
  Music,
  Heart,
  Plus,
  Trash2,
  Eye,
  Edit3,
  ChevronUp,
  ChevronDown,
  Power,
  RotateCcw,
  Layers,
} from 'lucide-react';
import type { GiftSection, QuizQuestion, SecretMessage, SectionType } from '@/types/gift';
import {
  GIFT_FEATURE_CATALOG,
  FEATURE_CATEGORIES,
  FeatureCategory,
  getFeatureStatus,
} from '@/lib/gifts/features';
import {
  MemoryQuizEditor,
  SecretMessagesEditor,
  FutureWishesEditor,
} from './editors/FeatureContentEditors';

interface ManageGiftFeaturesPanelProps {
  sections: GiftSection[];
  onUpdateSections: (next: GiftSection[]) => void;
  onJumpToEditorStep: (step: number, previewSectionId?: string) => void;
  onPreviewSection: (previewSectionId: string) => void;
  onRemoveFeatureContent?: (sectionType: SectionType) => void;
  quizQuestions: QuizQuestion[];
  onChangeQuizQuestions: (next: QuizQuestion[]) => void;
  secretMessages: SecretMessage[];
  onChangeSecretMessages: (next: SecretMessage[]) => void;
  wishes: string[];
  onChangeWishes: (next: string[]) => void;
  contentCounts: Partial<Record<SectionType, string>>;
}

function getFeatureIcon(type: SectionType) {
  switch (type) {
    case 'gift_box':
      return GiftIcon;
    case 'celebration':
      return Cake;
    case 'memory_wall':
      return Layers;
    case 'memories':
      return Images;
    case 'timeline':
      return Clock;
    case 'quiz':
      return HelpCircle;
    case 'scratch_card':
      return Sparkles;
    case 'secret_messages':
      return Lock;
    case 'future_wishes':
      return Star;
    case 'letters':
      return FileText;
    case 'closing':
      return Heart;
    case 'music':
      return Music;
    default:
      return ImageIcon;
  }
}

export function ManageGiftFeaturesPanel({
  sections,
  onUpdateSections,
  onJumpToEditorStep,
  onPreviewSection,
  onRemoveFeatureContent,
  quizQuestions,
  onChangeQuizQuestions,
  secretMessages,
  onChangeSecretMessages,
  wishes,
  onChangeWishes,
  contentCounts,
}: ManageGiftFeaturesPanelProps) {
  const [selectedCategory, setSelectedCategory] = useState<'All' | FeatureCategory>('All');
  const [confirmRemoveType, setConfirmRemoveType] = useState<SectionType | null>(null);
  const [expandedInlineEditor, setExpandedInlineEditor] = useState<SectionType | null>(null);

  const sectionByType = new Map<SectionType, GiftSection>();
  for (const s of sections) {
    sectionByType.set(s.section_type, s);
  }

  const orderedSections = [...sections].sort((a, b) => a.display_order - b.display_order);

  const upsertSection = (
    sectionType: SectionType,
    updater: (prev: GiftSection | undefined) => GiftSection
  ) => {
    const exists = sections.some((s) => s.section_type === sectionType);
    const updated = exists
      ? sections.map((s) => (s.section_type === sectionType ? updater(s) : s))
      : [...sections, updater(undefined)];
    onUpdateSections(updated.sort((a, b) => a.display_order - b.display_order));
  };

  const handleAddFeature = (sectionType: SectionType) => {
    const def = GIFT_FEATURE_CATALOG.find((f) => f.sectionType === sectionType);
    const maxOrder = sections.reduce((m, s) => Math.max(m, s.display_order || 0), 0);

    upsertSection(sectionType, (prev) => ({
      id: prev?.id || String(Date.now()),
      section_type: sectionType,
      display_order: prev?.added === false ? maxOrder + 1 : prev?.display_order ?? def?.defaultOrder ?? maxOrder + 1,
      enabled: true,
      added: true,
    }));

    // For inline-managed interactive modules, automatically add an editable starter row only if completely empty
    if (sectionType === 'quiz' && quizQuestions.length === 0) {
      onChangeQuizQuestions([
        {
          id: `q-${Date.now()}`,
          question: '',
          display_order: 1,
          options: [
            { id: `qo-${Date.now()}-1`, option_text: '', is_correct: true, display_order: 1 },
            { id: `qo-${Date.now()}-2`, option_text: '', is_correct: false, display_order: 2 },
          ],
        },
      ]);
      setExpandedInlineEditor('quiz');
    } else if (sectionType === 'secret_messages' && secretMessages.length === 0) {
      onChangeSecretMessages([
        {
          id: `sec-${Date.now()}`,
          title: 'Tap to reveal a secret note...',
          content: '',
          reveal_type: 'tap',
          display_order: 1,
        },
      ]);
      setExpandedInlineEditor('secret_messages');
    } else if (sectionType === 'future_wishes' && wishes.length === 0) {
      onChangeWishes(['']);
      setExpandedInlineEditor('future_wishes');
    }

    if (def) {
      onPreviewSection(def.previewSectionId);
    }
  };

  const handleToggleEnabled = (sectionType: SectionType, nextEnabled: boolean) => {
    upsertSection(sectionType, (prev) => {
      const def = GIFT_FEATURE_CATALOG.find((f) => f.sectionType === sectionType);
      return {
        id: prev?.id || String(Date.now()),
        section_type: sectionType,
        display_order: prev?.display_order ?? def?.defaultOrder ?? 10,
        enabled: nextEnabled,
        added: true,
      };
    });
  };

  const handleConfirmPermanentRemove = (sectionType: SectionType) => {
    upsertSection(sectionType, (prev) => {
      const def = GIFT_FEATURE_CATALOG.find((f) => f.sectionType === sectionType);
      return {
        id: prev?.id || String(Date.now()),
        section_type: sectionType,
        display_order: prev?.display_order ?? def?.defaultOrder ?? 99,
        enabled: false,
        added: false,
      };
    });
    if (onRemoveFeatureContent) {
      onRemoveFeatureContent(sectionType);
    }
    setConfirmRemoveType(null);
    if (expandedInlineEditor === sectionType) {
      setExpandedInlineEditor(null);
    }
  };

  const handleReorder = (sectionType: SectionType, dir: -1 | 1) => {
    const orderableActive = orderedSections.filter(
      (s) =>
        s.added !== false &&
        GIFT_FEATURE_CATALOG.find((f) => f.sectionType === s.section_type)?.supportsOrdering
    );
    const idx = orderableActive.findIndex((s) => s.section_type === sectionType);
    const targetIdx = idx + dir;
    if (idx === -1 || targetIdx < 0 || targetIdx >= orderableActive.length) return;

    const currentItem = orderableActive[idx];
    const swapItem = orderableActive[targetIdx];

    const updated = sections.map((s) => {
      if (s.section_type === currentItem.section_type) {
        return { ...s, display_order: swapItem.display_order };
      }
      if (s.section_type === swapItem.section_type) {
        return { ...s, display_order: currentItem.display_order };
      }
      return s;
    });

    onUpdateSections(updated.sort((a, b) => a.display_order - b.display_order));
  };

  const filteredCatalog = GIFT_FEATURE_CATALOG.filter(
    (def) => selectedCategory === 'All' || def.category === selectedCategory
  );

  const activeItems = filteredCatalog
    .filter((def) => getFeatureStatus(sectionByType.get(def.sectionType)) === 'active')
    .sort((a, b) => {
      const oa = sectionByType.get(a.sectionType)?.display_order ?? a.defaultOrder;
      const ob = sectionByType.get(b.sectionType)?.display_order ?? b.defaultOrder;
      return oa - ob;
    });

  const disabledItems = filteredCatalog.filter(
    (def) => getFeatureStatus(sectionByType.get(def.sectionType)) === 'disabled'
  );

  const availableItems = filteredCatalog.filter(
    (def) => getFeatureStatus(sectionByType.get(def.sectionType)) === 'available'
  );

  const renderFeatureCard = (def: (typeof GIFT_FEATURE_CATALOG)[number]) => {
    const sec = sectionByType.get(def.sectionType);
    const status = getFeatureStatus(sec);
    const Icon = getFeatureIcon(def.sectionType);
    const isConfirmingRemove = confirmRemoveType === def.sectionType;
    const isInlineOpen = expandedInlineEditor === def.sectionType;
    const supportsInline =
      def.sectionType === 'quiz' ||
      def.sectionType === 'secret_messages' ||
      def.sectionType === 'future_wishes';

    const orderableActive = orderedSections.filter(
      (s) =>
        s.added !== false &&
        GIFT_FEATURE_CATALOG.find((f) => f.sectionType === s.section_type)?.supportsOrdering
    );
    const orderIdx = orderableActive.findIndex((s) => s.section_type === def.sectionType);

    return (
      <div
        key={def.sectionType}
        className={`p-4 rounded-2xl border transition-all space-y-3 ${
          status === 'active'
            ? 'border-platform-violet/35 bg-platform-card shadow-xs'
            : status === 'disabled'
            ? 'border-amber-400/40 bg-amber-50/40 dark:bg-amber-950/20'
            : 'border-platform-border bg-platform-cardSubtle/70'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                status === 'active'
                  ? 'bg-platform-violet/15 text-platform-violet'
                  : status === 'disabled'
                  ? 'bg-amber-500/15 text-amber-600'
                  : 'bg-platform-hover text-platform-muted'
              }`}
            >
              <Icon className="w-5 h-5" />
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-platform-text">{def.name}</h3>
                {status === 'active' && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                    Active
                  </span>
                )}
                {status === 'disabled' && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300">
                    Disabled (Saved)
                  </span>
                )}
                {contentCounts[def.sectionType] && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-platform-hover text-platform-muted">
                    {contentCounts[def.sectionType]}
                  </span>
                )}
              </div>
              <p className="text-xs text-platform-muted mt-0.5 leading-relaxed">
                {def.description}
              </p>
            </div>
          </div>

          {/* Controls */}
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {status === 'available' && (
              <button
                type="button"
                onClick={() => handleAddFeature(def.sectionType)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-platform-violet text-white text-xs font-semibold hover:brightness-110 transition-all cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Feature</span>
              </button>
            )}

            {status === 'disabled' && (
              <button
                type="button"
                onClick={() => handleToggleEnabled(def.sectionType, true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 transition-all cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restore & Enable</span>
              </button>
            )}

            {status === 'active' && (
              <>
                {def.supportsOrdering && orderIdx !== -1 && (
                  <div className="inline-flex items-center rounded-xl border border-platform-border bg-platform-cardSubtle overflow-hidden">
                    <button
                      type="button"
                      disabled={orderIdx === 0}
                      onClick={() => handleReorder(def.sectionType, -1)}
                      className="p-1.5 text-platform-muted hover:text-platform-text disabled:opacity-30 cursor-pointer"
                      title="Move feature up"
                    >
                      <ChevronUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={orderIdx === orderableActive.length - 1}
                      onClick={() => handleReorder(def.sectionType, 1)}
                      className="p-1.5 text-platform-muted hover:text-platform-text disabled:opacity-30 border-l border-platform-border cursor-pointer"
                      title="Move feature down"
                    >
                      <ChevronDown className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    if (supportsInline) {
                      setExpandedInlineEditor(isInlineOpen ? null : def.sectionType);
                    } else {
                      onJumpToEditorStep(def.editorStep, def.previewSectionId);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-platform-border text-xs font-medium text-platform-text hover:bg-platform-hover cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>{isInlineOpen ? 'Close' : 'Edit'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => onPreviewSection(def.previewSectionId)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-platform-border text-xs font-medium text-platform-text hover:bg-platform-hover cursor-pointer"
                  title="Jump live preview to this section"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Preview</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleToggleEnabled(def.sectionType, false)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-amber-300/70 text-xs font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer"
                  title="Temporarily hide from recipients while keeping your saved content"
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>Disable</span>
                </button>
              </>
            )}

            {status !== 'available' && (
              <button
                type="button"
                onClick={() => setConfirmRemoveType(isConfirmingRemove ? null : def.sectionType)}
                className="p-2 rounded-xl border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                title="Remove feature permanently"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Inline Confirmation before Permanently Removing a Feature */}
        {isConfirmingRemove && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <span className="text-rose-800 dark:text-rose-200 font-medium">
              Permanently remove &ldquo;{def.name}&rdquo;? (Or use Disable to temporarily hide while keeping content.)
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmRemoveType(null)}
                className="px-2.5 py-1 rounded-lg border border-platform-border bg-platform-card text-platform-text cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleConfirmPermanentRemove(def.sectionType)}
                className="px-2.5 py-1 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700 cursor-pointer"
              >
                Confirm Remove
              </button>
            </div>
          </div>
        )}

        {/* Inline Feature Content Editor */}
        {isInlineOpen && status === 'active' && (
          <div className="pt-3 border-t border-platform-border">
            {def.sectionType === 'quiz' && (
              <MemoryQuizEditor
                questions={quizQuestions}
                onChange={onChangeQuizQuestions}
              />
            )}
            {def.sectionType === 'secret_messages' && (
              <SecretMessagesEditor
                messages={secretMessages}
                onChange={onChangeSecretMessages}
              />
            )}
            {def.sectionType === 'future_wishes' && (
              <FutureWishesEditor wishes={wishes} onChange={onChangeWishes} />
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-serif text-xl sm:text-2xl text-platform-text font-normal">
          Manage Gift Features
        </h2>
        <p className="mt-1 text-xs text-platform-muted">
          Add, remove, disable, edit content, or reorder every section inside your gift. Recipients see only active features with content—nothing appears automatically without your control.
        </p>
      </div>

      {/* Category Pills */}
      <div className="flex flex-wrap gap-1.5">
        {(['All', ...FEATURE_CATEGORIES] as const).map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setSelectedCategory(cat)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
              selectedCategory === cat
                ? 'bg-platform-violet text-white shadow-xs'
                : 'bg-platform-cardSubtle text-platform-muted hover:text-platform-text border border-platform-border'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      {/* Currently Active */}
      <div className="space-y-2.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
          Currently Active ({activeItems.length})
        </h3>
        {activeItems.length === 0 ? (
          <p className="text-xs text-platform-muted p-3 rounded-xl border border-dashed border-platform-border">
            No active features in this category yet. Add one below!
          </p>
        ) : (
          <div className="space-y-2.5">{activeItems.map(renderFeatureCard)}</div>
        )}
      </div>

      {/* Temporarily Disabled */}
      {disabledItems.length > 0 && (
        <div className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400">
            Temporarily Disabled — Saved Content Retained ({disabledItems.length})
          </h3>
          <div className="space-y-2.5">{disabledItems.map(renderFeatureCard)}</div>
        </div>
      )}

      {/* Available to Add */}
      {availableItems.length > 0 && (
        <div className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-platform-muted">
            Available to Add ({availableItems.length})
          </h3>
          <div className="space-y-2.5">{availableItems.map(renderFeatureCard)}</div>
        </div>
      )}
    </div>
  );
}
