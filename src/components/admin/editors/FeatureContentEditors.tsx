'use client';

import React from 'react';
import {
  Plus,
  Trash2,
  CheckCircle2,
  Circle,
  Lock,
  HelpCircle,
  Sparkles,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';
import type { QuizQuestion, SecretMessage } from '@/types/gift';

interface MemoryQuizEditorProps {
  questions: QuizQuestion[];
  onChange: (next: QuizQuestion[]) => void;
}

export function MemoryQuizEditor({ questions, onChange }: MemoryQuizEditorProps) {
  const handleAddQuestion = () => {
    const idBase = Date.now();
    const newQ: QuizQuestion = {
      id: `q-${idBase}`,
      question: '',
      display_order: questions.length + 1,
      options: [
        { id: `qo-${idBase}-1`, option_text: '', is_correct: true, display_order: 1 },
        { id: `qo-${idBase}-2`, option_text: '', is_correct: false, display_order: 2 },
      ],
    };
    onChange([...questions, newQ]);
  };

  const handleRemoveQuestion = (qIdx: number) => {
    onChange(
      questions
        .filter((_, idx) => idx !== qIdx)
        .map((q, idx) => ({ ...q, display_order: idx + 1 }))
    );
  };

  const handleQuestionText = (qIdx: number, val: string) => {
    onChange(questions.map((q, idx) => (idx === qIdx ? { ...q, question: val } : q)));
  };

  const handleAddOption = (qIdx: number) => {
    onChange(
      questions.map((q, idx) => {
        if (idx !== qIdx) return q;
        const optId = `qo-${Date.now()}-${q.options.length + 1}`;
        return {
          ...q,
          options: [
            ...q.options,
            {
              id: optId,
              option_text: '',
              is_correct: q.options.length === 0,
              display_order: q.options.length + 1,
            },
          ],
        };
      })
    );
  };

  const handleOptionText = (qIdx: number, oIdx: number, val: string) => {
    onChange(
      questions.map((q, idx) => {
        if (idx !== qIdx) return q;
        return {
          ...q,
          options: q.options.map((opt, j) => (j === oIdx ? { ...opt, option_text: val } : opt)),
        };
      })
    );
  };

  const handleSetCorrect = (qIdx: number, oIdx: number) => {
    onChange(
      questions.map((q, idx) => {
        if (idx !== qIdx) return q;
        return {
          ...q,
          options: q.options.map((opt, j) => ({ ...opt, is_correct: j === oIdx })),
        };
      })
    );
  };

  const handleRemoveOption = (qIdx: number, oIdx: number) => {
    onChange(
      questions.map((q, idx) => {
        if (idx !== qIdx || q.options.length <= 2) return q;
        const remaining = q.options.filter((_, j) => j !== oIdx);
        const hasCorrect = remaining.some((o) => o.is_correct);
        return {
          ...q,
          options: remaining.map((opt, j) => ({
            ...opt,
            is_correct: hasCorrect ? opt.is_correct : j === 0,
            display_order: j + 1,
          })),
        };
      })
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-platform-text">
          <HelpCircle className="w-4 h-4 text-platform-violet" />
          <span>Memory Quiz Questions ({questions.length})</span>
        </div>
        <button
          type="button"
          onClick={handleAddQuestion}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-platform-violet text-white text-xs font-medium hover:brightness-110 transition-all cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add Question</span>
        </button>
      </div>

      {questions.length === 0 ? (
        <div className="p-4 rounded-xl border border-dashed border-platform-border text-xs text-platform-muted text-center">
          No quiz questions yet. Click &ldquo;Add Question&rdquo; above to create one—empty quizzes never appear in the published gift.
        </div>
      ) : (
        <div className="space-y-3">
          {questions.map((q, qIdx) => (
            <div
              key={q.id || qIdx}
              className="p-3.5 rounded-2xl border border-platform-border bg-platform-cardSubtle space-y-3"
            >
              <div className="flex items-start gap-2">
                <span className="mt-2 text-[11px] font-mono font-semibold text-platform-muted shrink-0">
                  Q{qIdx + 1}
                </span>
                <input
                  type="text"
                  value={q.question}
                  onChange={(e) => handleQuestionText(qIdx, e.target.value)}
                  placeholder="Enter your trivia question..."
                  className="flex-1 px-3 py-2 rounded-xl border border-platform-inputBorder bg-platform-inputBg text-platform-text text-xs font-medium focus:ring-2 focus:ring-platform-violet/40 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleRemoveQuestion(qIdx)}
                  className="p-2 text-platform-muted hover:text-rose-500 rounded-lg transition-colors cursor-pointer"
                  title="Delete question"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-2 pl-6">
                <p className="text-[11px] text-platform-muted">
                  Answer Options (tap circle to mark the correct answer):
                </p>
                {q.options.map((opt, oIdx) => (
                  <div key={opt.id || oIdx} className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleSetCorrect(qIdx, oIdx)}
                      title={opt.is_correct ? 'Correct answer' : 'Mark as correct answer'}
                      className={`p-1 rounded-full transition-colors cursor-pointer ${
                        opt.is_correct
                          ? 'text-emerald-600'
                          : 'text-platform-muted hover:text-platform-text'
                      }`}
                    >
                      {opt.is_correct ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <Circle className="w-4 h-4" />
                      )}
                    </button>
                    <input
                      type="text"
                      value={opt.option_text}
                      onChange={(e) => handleOptionText(qIdx, oIdx, e.target.value)}
                      placeholder={`Option ${oIdx + 1}`}
                      className="flex-1 px-2.5 py-1.5 rounded-lg border border-platform-inputBorder bg-platform-inputBg text-platform-text text-xs focus:ring-1 focus:ring-platform-violet focus:outline-none"
                    />
                    {q.options.length > 2 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveOption(qIdx, oIdx)}
                        className="p-1 text-platform-muted hover:text-rose-500 cursor-pointer"
                        title="Remove option"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
                {q.options.length < 6 && (
                  <button
                    type="button"
                    onClick={() => handleAddOption(qIdx)}
                    className="text-[11px] font-semibold text-platform-violet hover:underline inline-flex items-center gap-1 cursor-pointer mt-1"
                  >
                    <Plus className="w-3 h-3" /> Add Option
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface SecretMessagesEditorProps {
  messages: SecretMessage[];
  onChange: (next: SecretMessage[]) => void;
}

export function SecretMessagesEditor({ messages, onChange }: SecretMessagesEditorProps) {
  const handleAdd = () => {
    const newMsg: SecretMessage = {
      id: `sec-${Date.now()}`,
      title: 'Tap to reveal a hidden note...',
      content: '',
      reveal_type: 'tap',
      display_order: messages.length + 1,
    };
    onChange([...messages, newMsg]);
  };

  const handleUpdate = (idx: number, patch: Partial<SecretMessage>) => {
    onChange(messages.map((m, i) => (i === idx ? { ...m, ...patch } : m)));
  };

  const handleDelete = (idx: number) => {
    onChange(
      messages
        .filter((_, i) => i !== idx)
        .map((m, i) => ({ ...m, display_order: i + 1 }))
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-platform-text">
          <Lock className="w-4 h-4 text-platform-violet" />
          <span>Secret Messages ({messages.length})</span>
        </div>
        <button
          type="button"
          onClick={handleAdd}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-platform-violet text-white text-xs font-medium hover:brightness-110 transition-all cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add Secret Message</span>
        </button>
      </div>

      {messages.length === 0 ? (
        <div className="p-4 rounded-xl border border-dashed border-platform-border text-xs text-platform-muted text-center">
          No secret messages added. Click &ldquo;Add Secret Message&rdquo; above—when empty, this section never renders for recipients.
        </div>
      ) : (
        <div className="space-y-3">
          {messages.map((msg, idx) => (
            <div
              key={msg.id || idx}
              className="p-3.5 rounded-2xl border border-platform-border bg-platform-cardSubtle space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-platform-muted">
                  Secret Note #{idx + 1}
                </span>
                <button
                  type="button"
                  onClick={() => handleDelete(idx)}
                  className="p-1.5 text-platform-muted hover:text-rose-500 rounded-lg transition-colors cursor-pointer"
                  title="Delete secret message"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-platform-muted mb-1">
                  Reveal Prompt / Hint Title
                </label>
                <input
                  type="text"
                  value={msg.title}
                  onChange={(e) => handleUpdate(idx, { title: e.target.value })}
                  placeholder="e.g. Tap to read an unspoken memory..."
                  className="w-full px-3 py-2 rounded-xl border border-platform-inputBorder bg-platform-inputBg text-platform-text text-xs focus:ring-2 focus:ring-platform-violet/40 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-platform-muted mb-1">
                  Secret Message Content
                </label>
                <textarea
                  rows={2}
                  value={msg.content}
                  onChange={(e) => handleUpdate(idx, { content: e.target.value })}
                  placeholder="Write the hidden note revealed when clicked..."
                  className="w-full px-3 py-2 rounded-xl border border-platform-inputBorder bg-platform-inputBg text-platform-text text-xs focus:ring-2 focus:ring-platform-violet/40 focus:outline-none"
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface FutureWishesEditorProps {
  wishes: string[];
  onChange: (next: string[]) => void;
}

export function FutureWishesEditor({ wishes, onChange }: FutureWishesEditorProps) {
  const handleMove = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= wishes.length) return;
    const copy = [...wishes];
    const [moved] = copy.splice(idx, 1);
    copy.splice(target, 0, moved);
    onChange(copy);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-platform-text">
          <Sparkles className="w-4 h-4 text-platform-violet" />
          <span>Future Wishes ({wishes.length})</span>
        </div>
        <button
          type="button"
          onClick={() => onChange([...wishes, ''])}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-platform-violet text-white text-xs font-medium hover:brightness-110 transition-all cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add Wish</span>
        </button>
      </div>

      {wishes.length === 0 ? (
        <div className="p-4 rounded-xl border border-dashed border-platform-border text-xs text-platform-muted text-center">
          No wishes added yet. Empty Future Wishes sections never appear in published gifts.
        </div>
      ) : (
        <div className="space-y-2">
          {wishes.map((w, idx) => (
            <div key={idx} className="flex items-center gap-1.5">
              <div className="flex flex-col">
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => handleMove(idx, -1)}
                  className="p-0.5 text-platform-muted hover:text-platform-text disabled:opacity-25 cursor-pointer"
                  title="Move wish up"
                >
                  <ChevronUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={idx === wishes.length - 1}
                  onClick={() => handleMove(idx, 1)}
                  className="p-0.5 text-platform-muted hover:text-platform-text disabled:opacity-25 cursor-pointer"
                  title="Move wish down"
                >
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>
              </div>
              <input
                type="text"
                value={w}
                onChange={(e) =>
                  onChange(wishes.map((item, j) => (j === idx ? e.target.value : item)))
                }
                placeholder={`Wish #${idx + 1}...`}
                className="flex-1 px-3 py-2 rounded-xl border border-platform-inputBorder bg-platform-inputBg text-platform-text text-xs focus:ring-2 focus:ring-platform-violet/40 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => onChange(wishes.filter((_, j) => j !== idx))}
                className="p-1.5 text-platform-muted hover:text-rose-500 cursor-pointer"
                title="Delete wish"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
