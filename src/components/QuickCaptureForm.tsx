import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, Clock, Plus, X } from 'lucide-react';
import { TaskTag } from '../types';
import { addDaysISO, todayISO } from '../lib/dates';
import { formatShortDateRu, resolveQuickCaptureIntent } from '../lib/viewHelpers';

export const CAPTURE_TAGS: TaskTag[] = ['Учёба', 'Быт', 'Зал', 'Личное'];
const DURATION_OPTIONS = [30, 45, 60, 90, 120] as const;

export interface QuickCaptureDraft {
  text: string;
  autoPlace: boolean;
  tag: TaskTag;
  tagOverridden?: boolean;
  overrideDate: string | null;
  overrideStartTime: string | null;
  overrideDurationMins: number | null;
}

export function createEmptyQuickCaptureDraft(defaultDate?: string): QuickCaptureDraft {
  return {
    text: '',
    autoPlace: true,
    tag: 'Учёба',
    tagOverridden: false,
    overrideDate: defaultDate || null,
    overrideStartTime: null,
    overrideDurationMins: null,
  };
}

export interface QuickCaptureFormProps {
  draft: QuickCaptureDraft;
  onChangeDraft: (patch: Partial<QuickCaptureDraft>) => void;
  hasCloudConfig: boolean;
  defaultDate?: string;
  compact?: boolean;
  autoFocus?: boolean;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  onQuickAdd: (text: string, autoPlace: boolean, tag: TaskTag) => void;
  onAddTaskAtSlot: (payload: {
    title: string;
    tag: TaskTag;
    date: string;
    startTime: string;
    endTime: string;
  }) => void;
  onSubmitCapture?: (draft: QuickCaptureDraft, defaultDate?: string) => { ok: boolean; error?: string };
  onSubmitted?: () => void;
  onCancel?: () => void;
}

export const QuickCaptureForm: React.FC<QuickCaptureFormProps> = ({
  draft,
  onChangeDraft,
  hasCloudConfig,
  defaultDate,
  compact = false,
  autoFocus = false,
  inputRef: externalRef,
  onQuickAdd,
  onAddTaskAtSlot,
  onSubmitCapture,
  onSubmitted,
  onCancel,
}) => {
  const localRef = useRef<HTMLInputElement | null>(null);
  const inputRef = externalRef || localRef;
  const submittingRef = useRef(false);
  const lastSubmittedRef = useRef<{ text: string; at: number } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(!compact);
  const [editingParam, setEditingParam] = useState<'none' | 'date' | 'time' | 'dur'>('none');

  const today = todayISO();
  const baseDate = defaultDate || today;

  useEffect(() => {
    if (!autoFocus) return;
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [autoFocus, inputRef]);

  const intent = useMemo(
    () => resolveQuickCaptureIntent(draft, baseDate),
    [draft, baseDate]
  );

  const effectiveDate = intent.effectiveDate;
  const effectiveStart = intent.effectiveStart || '';
  const effectiveDuration = intent.effectiveDurationMins;
  const intervalPreview = intent.intervalPreview;

  const dayChipLabel = useMemo(() => {
    if (effectiveDate === today) return 'Сегодня';
    if (effectiveDate === addDaysISO(today, 1)) return 'Завтра';
    return formatShortDateRu(effectiveDate);
  }, [effectiveDate, today]);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (submittingRef.current) return;
    const liveIntent = resolveQuickCaptureIntent(draft, baseDate);
    if (!liveIntent.trimmedText) {
      setErrorMsg('Введите текст задачи или мысли');
      return;
    }
    const now = Date.now();
    if (
      lastSubmittedRef.current &&
      lastSubmittedRef.current.text === liveIntent.trimmedText &&
      now - lastSubmittedRef.current.at < 250
    ) {
      return;
    }
    setErrorMsg(null);
    submittingRef.current = true;
    lastSubmittedRef.current = { text: liveIntent.trimmedText, at: now };
    try {
      if (onSubmitCapture) {
        const res = onSubmitCapture(draft, baseDate);
        if (!res.ok) {
          lastSubmittedRef.current = null;
          setErrorMsg(res.error || 'Не удалось сохранить запись — проверьте параметры');
          if (liveIntent.mode === 'plan') setEditingParam('time');
          return;
        }
      } else if (liveIntent.mode === 'inbox') {
        onQuickAdd(liveIntent.trimmedText, false, draft.tag);
      } else if (liveIntent.needsManualTime) {
        lastSubmittedRef.current = null;
        setErrorMsg('Укажите время начала вручную');
        setEditingParam('time');
        return;
      } else if (liveIntent.intervalPreview && liveIntent.hasExplicitOverrides) {
        onAddTaskAtSlot({
          title: liveIntent.title,
          tag: liveIntent.tag,
          date: liveIntent.intervalPreview.startDate,
          startTime: liveIntent.intervalPreview.startTime,
          endTime: liveIntent.intervalPreview.endTime,
        });
      } else if (liveIntent.hasExplicitOverrides || liveIntent.hasExplicitDate) {
        lastSubmittedRef.current = null;
        setErrorMsg('Укажите время начала вручную');
        setEditingParam('time');
        return;
      } else {
        onQuickAdd(liveIntent.trimmedText, true, draft.tag);
      }

      onChangeDraft({
        text: '',
        tag: 'Учёба',
        tagOverridden: false,
        overrideDate: null,
        overrideStartTime: null,
        overrideDurationMins: null,
      });
      setEditingParam('none');
      if (compact) setExpanded(false);
      onSubmitted?.();
    } catch (err) {
      lastSubmittedRef.current = null;
      // Preserve user input on error
      setErrorMsg(err instanceof Error ? err.message : 'Не удалось сохранить запись');
    } finally {
      submittingRef.current = false;
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSubmit();
    } else if (e.key === 'Escape' && compact) {
      if (draft.text.trim()) {
        setEditingParam('none');
      } else {
        onChangeDraft({
          tag: 'Учёба',
          tagOverridden: false,
          overrideDate: null,
          overrideStartTime: null,
          overrideDurationMins: null,
        });
        setExpanded(false);
        onCancel?.();
      }
    }
  };

  const showDetails = !compact || expanded || draft.text.trim().length > 0;
  const submitLabel = draft.autoPlace ? 'Добавить в план' : 'Во входящие';

  return (
    <form
      onSubmit={handleSubmit}
      className={
        compact && !showDetails
          ? 'border-b border-[var(--border)] pb-2.5'
          : 'rounded-[14px] bg-[var(--bg-elevated)] shadow-card border border-[var(--border)] p-3.5 space-y-3 transition-colors'
      }
      noValidate
    >
      <div className="flex items-center gap-2">
        <label htmlFor={compact ? 'b1-qc-desktop' : 'b1-qc-sheet'} className="sr-only">
          Новая запись
        </label>
        {compact && !showDetails && (
          <Plus className="w-[18px] h-[18px] text-[var(--accent)] shrink-0" strokeWidth={1.75} />
        )}
        <input
          id={compact ? 'b1-qc-desktop' : 'b1-qc-sheet'}
          ref={inputRef}
          type="text"
          value={draft.text}
          onFocus={() => setExpanded(true)}
          onChange={(e) => {
            if (errorMsg) setErrorMsg(null);
            onChangeDraft({ text: e.target.value });
          }}
          onKeyDown={handleKeyDown}
          placeholder={
            draft.autoPlace ? 'Записать задачу или мысль…' : 'Идея во входящие…'
          }
          className="flex-1 min-w-0 bg-transparent text-[16px] leading-6 text-[var(--text)] placeholder:text-[var(--text-tertiary)] focus:outline-none py-1"
        />
        {draft.text.length > 0 && (
          <button
            type="button"
            onClick={() => {
              onChangeDraft({
                text: '',
                tag: 'Учёба',
                tagOverridden: false,
                overrideDate: null,
                overrideStartTime: null,
                overrideDurationMins: null,
              });
              setEditingParam('none');
              setErrorMsg(null);
              inputRef.current?.focus();
            }}
            aria-label="Очистить поле"
            className="min-h-[36px] min-w-[36px] sm:min-h-[32px] sm:min-w-[32px] rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] transition-colors shrink-0"
          >
            <X className="w-4 h-4" strokeWidth={1.75} />
          </button>
        )}
        {compact && !showDetails && hasCloudConfig && draft.autoPlace && (
          <span className="text-[12.5px] text-[var(--text-tertiary)] shrink-0">iCloud</span>
        )}
      </div>

      {showDetails && (
        <>
          {/* Interactive parsed / explicit parameter chips (shown in Plan mode) */}
          {draft.autoPlace && (draft.text.trim().length > 0 || intent.hasExplicitOverrides || editingParam !== 'none') && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditingParam(editingParam === 'date' ? 'none' : 'date')}
                  className="min-h-[32px] px-3 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[13px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity"
                >
                  <Calendar className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>{dayChipLabel}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setEditingParam(editingParam === 'time' ? 'none' : 'time')}
                  className="min-h-[32px] px-3 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[13px] font-medium inline-flex items-center gap-1.5 tabular-nums hover:opacity-90 transition-opacity"
                >
                  <Clock className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>
                    {intervalPreview
                      ? `${intervalPreview.startTime} — ${intervalPreview.endTime}${intervalPreview.wrapsNextDay ? ' (+1 дн.)' : ''}`
                      : 'Время авто'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setEditingParam(editingParam === 'dur' ? 'none' : 'dur')}
                  className="min-h-[32px] px-3 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[13px] font-medium tabular-nums hover:text-[var(--text)] transition-colors"
                >
                  {effectiveDuration} мин
                </button>
              </div>

              {editingParam === 'date' && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onChangeDraft({ overrideDate: today })}
                    className={`min-h-[36px] px-3 rounded-lg text-[13px] font-medium ${
                      effectiveDate === today
                        ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                    }`}
                  >
                    Сегодня
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeDraft({ overrideDate: addDaysISO(today, 1) })}
                    className={`min-h-[36px] px-3 rounded-lg text-[13px] font-medium ${
                      effectiveDate === addDaysISO(today, 1)
                        ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                    }`}
                  >
                    Завтра
                  </button>
                  <input
                    type="date"
                    aria-label="Дата задачи"
                    value={effectiveDate}
                    onChange={(e) => onChangeDraft({ overrideDate: e.target.value || null })}
                    className="h-9 rounded-lg border border-[var(--ctrl-border)] bg-[var(--bg)] px-2.5 text-[14px] tabular-nums text-[var(--text)]"
                  />
                </div>
              )}

              {editingParam === 'time' && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <input
                    type="time"
                    aria-label="Время начала"
                    value={effectiveStart || '15:00'}
                    onChange={(e) => {
                      const val = e.target.value;
                      onChangeDraft({
                        overrideStartTime: val || null,
                        overrideDurationMins: effectiveDuration,
                      });
                    }}
                    className="h-9 rounded-lg border border-[var(--ctrl-border)] bg-[var(--bg)] px-2.5 text-[14px] tabular-nums text-[var(--text)]"
                  />
                  {intervalPreview && (
                    <span className="text-[13px] tabular-nums text-[var(--text-secondary)]">
                      до {intervalPreview.endTime}
                      {intervalPreview.wrapsNextDay ? ` (${formatShortDateRu(intervalPreview.endDate)})` : ''}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onChangeDraft({ overrideStartTime: null })}
                    className="min-h-[36px] px-2.5 rounded-lg text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                  >
                    Сбросить
                  </button>
                </div>
              )}

              {editingParam === 'dur' && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {DURATION_OPTIONS.map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => onChangeDraft({ overrideDurationMins: mins })}
                      className={`min-h-[36px] px-3 rounded-lg text-[13px] font-medium tabular-nums ${
                        effectiveDuration === mins
                          ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                          : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {mins} мин
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Destination & tags */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
            <div
              role="group"
              aria-label="Куда сохранить"
              className="grid grid-cols-2 sm:inline-flex w-full sm:w-auto rounded-[10px] bg-[var(--bg-subtle)] p-[3px] gap-0.5"
            >
              <button
                type="button"
                aria-pressed={draft.autoPlace}
                onClick={() => onChangeDraft({ autoPlace: true })}
                className={`min-h-[36px] sm:min-h-[32px] px-3 rounded-[8px] text-[13px] font-medium transition-colors ${
                  draft.autoPlace
                    ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                {hasCloudConfig ? 'В план · iCloud' : 'В план'}
              </button>
              <button
                type="button"
                aria-pressed={!draft.autoPlace}
                onClick={() => {
                  onChangeDraft({ autoPlace: false });
                  setEditingParam('none');
                }}
                className={`min-h-[36px] sm:min-h-[32px] px-3 rounded-[8px] text-[13px] font-medium transition-colors ${
                  !draft.autoPlace
                    ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                Во входящие
              </button>
            </div>

            <div className="flex items-center gap-1 flex-wrap">
              {CAPTURE_TAGS.map((tg) => {
                const activeTag = draft.tagOverridden ? draft.tag : intent.tag;
                return (
                  <button
                    key={tg}
                    type="button"
                    aria-pressed={activeTag === tg}
                    onClick={() => onChangeDraft({ tag: tg, tagOverridden: true })}
                    className={`min-h-[34px] sm:min-h-[30px] px-2.5 rounded-full text-[12.5px] font-medium transition-colors ${
                      activeTag === tg
                        ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text)]'
                    }`}
                  >
                    {tg}
                  </button>
                );
              })}
            </div>
          </div>

          {errorMsg && (
            <p role="alert" className="text-[13px] font-medium text-[var(--terra)]">
              {errorMsg}
            </p>
          )}

          <div className="flex items-center justify-end gap-2">
            {compact && (
              <button
                type="button"
                onClick={() => {
                  if (!draft.text.trim()) {
                    onChangeDraft({
                      tag: 'Учёба',
                      tagOverridden: false,
                      overrideDate: null,
                      overrideStartTime: null,
                      overrideDurationMins: null,
                    });
                  }
                  setExpanded(false);
                  setEditingParam('none');
                  onCancel?.();
                }}
                className="min-h-[38px] px-3 rounded-[10px] text-[13.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] transition-colors"
              >
                Свернуть
              </button>
            )}
            <button
              type="submit"
              aria-label={submitLabel}
              className={`${
                compact ? 'min-h-[38px] px-4' : 'w-full min-h-[44px] px-4'
              } rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] text-[14.5px] font-medium inline-flex items-center justify-center gap-1.5 active:scale-[0.98] transition-transform`}
            >
              <Plus className="w-4 h-4" strokeWidth={2} />
              <span>{submitLabel}</span>
            </button>
          </div>
        </>
      )}
    </form>
  );
};
