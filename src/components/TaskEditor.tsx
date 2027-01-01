import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Inbox,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { ScheduledTask, TaskTag } from '../types';
import { addDaysISO, formatDurationRu, todayISO } from '../lib/dates';
import { computeDurationMinutes, computeTimeInterval, formatShortDateRu } from '../lib/viewHelpers';
import { FocusTimerController } from '../hooks/useFocusTimer';

const TAGS: TaskTag[] = ['Учёба', 'Быт', 'Зал', 'Личное'];
const DURATION_CHIPS = [30, 45, 60, 90, 120] as const;

export interface TaskEditorDraft {
  taskId: string;
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  notes: string;
  dirtyTitle: boolean;
  dirtyDate: boolean;
  dirtyStart: boolean;
  dirtyEnd: boolean;
  dirtyNotes: boolean;
}

interface TaskEditorProps {
  task: ScheduledTask;
  focusTimer: FocusTimerController;
  hasCloudConfig: boolean;
  showInlineClose?: boolean;
  onClose: () => void;
  onUpdate: (taskId: string, patch: Partial<ScheduledTask>) => void;
  onToggleDone: (taskId: string) => void;
  onToggleStar: (taskId: string) => void;
  onDefer: (taskId: string, target: 'tomorrow' | 'inbox') => void;
  onDelete: (taskId: string) => void;
  onOpenFocusMode?: () => void;
  onDirtyChange?: (isDirty: boolean) => void;
  draftCacheRef?: React.MutableRefObject<Record<string, TaskEditorDraft>>;
}

export const TaskEditor: React.FC<TaskEditorProps> = ({
  task,
  focusTimer,
  hasCloudConfig,
  showInlineClose = true,
  onClose,
  onUpdate,
  onToggleDone,
  onToggleStar,
  onDefer,
  onDelete,
  onOpenFocusMode,
  onDirtyChange,
  draftCacheRef,
}) => {
  const [newSubtask, setNewSubtask] = useState('');
  const [draftTitle, setDraftTitle] = useState(task.title);
  const [draftDate, setDraftDate] = useState(task.date);
  const [draftStart, setDraftStart] = useState(task.startTime || '');
  const [draftEnd, setDraftEnd] = useState(task.endTime || '');
  const [draftNotes, setDraftNotes] = useState(task.notes || '');
  const [timeError, setTimeError] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [savedFlag, setSavedFlag] = useState<'idle' | 'saved'>('idle');
  const [fieldConflicts, setFieldConflicts] = useState<{
    title?: string;
    startTime?: string;
    endTime?: string;
    notes?: string;
  }>({});

  const dirtyRef = useRef({
    title: false,
    date: false,
    startTime: false,
    endTime: false,
    notes: false,
  });
  const baseRef = useRef({
    title: task.title,
    date: task.date,
    startTime: task.startTime || '',
    endTime: task.endTime || '',
    notes: task.notes || '',
  });
  const draftRef = useRef({
    title: task.title,
    date: task.date,
    startTime: task.startTime || '',
    endTime: task.endTime || '',
    notes: task.notes || '',
  });
  draftRef.current = {
    title: draftTitle,
    date: draftDate,
    startTime: draftStart,
    endTime: draftEnd,
    notes: draftNotes,
  };

  const reportDirty = () => {
    const any =
      dirtyRef.current.title ||
      dirtyRef.current.date ||
      dirtyRef.current.startTime ||
      dirtyRef.current.endTime ||
      dirtyRef.current.notes;
    onDirtyChange?.(any);
  };

  useEffect(() => {
    const cached = draftCacheRef?.current?.[task.id];
    const hasCachedDirty = Boolean(
      cached &&
        (cached.dirtyTitle ||
          cached.dirtyDate ||
          cached.dirtyStart ||
          cached.dirtyEnd ||
          cached.dirtyNotes)
    );
    setDraftTitle(hasCachedDirty && cached!.dirtyTitle ? cached!.title : task.title);
    setDraftDate(hasCachedDirty && cached!.dirtyDate ? cached!.date : task.date);
    setDraftStart(hasCachedDirty && cached!.dirtyStart ? cached!.startTime : task.startTime || '');
    setDraftEnd(hasCachedDirty && cached!.dirtyEnd ? cached!.endTime : task.endTime || '');
    setDraftNotes(hasCachedDirty && cached!.dirtyNotes ? cached!.notes : task.notes || '');
    baseRef.current = {
      title: task.title,
      date: task.date,
      startTime: task.startTime || '',
      endTime: task.endTime || '',
      notes: task.notes || '',
    };
    dirtyRef.current = {
      title: Boolean(hasCachedDirty && cached!.dirtyTitle),
      date: Boolean(hasCachedDirty && cached!.dirtyDate),
      startTime: Boolean(hasCachedDirty && cached!.dirtyStart),
      endTime: Boolean(hasCachedDirty && cached!.dirtyEnd),
      notes: Boolean(hasCachedDirty && cached!.dirtyNotes),
    };
    setFieldConflicts({});
    setTimeError(null);
    setMoreOpen(false);
    setSavedFlag('idle');
    onDirtyChange?.(hasCachedDirty);

    return () => {
      if (!draftCacheRef?.current) return;
      const d = dirtyRef.current;
      if (d.title || d.date || d.startTime || d.endTime || d.notes) {
        draftCacheRef.current[task.id] = {
          taskId: task.id,
          title: draftRef.current.title,
          date: draftRef.current.date,
          startTime: draftRef.current.startTime,
          endTime: draftRef.current.endTime,
          notes: draftRef.current.notes,
          dirtyTitle: d.title,
          dirtyDate: d.date,
          dirtyStart: d.startTime,
          dirtyEnd: d.endTime,
          dirtyNotes: d.notes,
        };
      } else {
        delete draftCacheRef.current[task.id];
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id]);

  // Keep untouched fields synced with live store/other-tab updates; surface conflict on same-field edits (D01)
  useEffect(() => {
    const liveTitle = task.title;
    const liveDate = task.date;
    const liveStart = task.startTime || '';
    const liveEnd = task.endTime || '';
    const liveNotes = task.notes || '';

    const syncField = (
      key: 'title' | 'startTime' | 'endTime' | 'notes',
      liveVal: string,
      draftVal: string,
      setter: (v: string) => void
    ) => {
      if (!dirtyRef.current[key]) {
        if (draftVal !== liveVal) setter(liveVal);
        baseRef.current[key] = liveVal;
        setFieldConflicts((prev) => (prev[key] !== undefined ? { ...prev, [key]: undefined } : prev));
      } else if (liveVal !== baseRef.current[key]) {
        baseRef.current[key] = liveVal;
        const comparableDraft = key === 'title' ? draftVal.trim() : draftVal;
        if (liveVal !== comparableDraft) {
          setFieldConflicts((prev) => ({ ...prev, [key]: liveVal }));
        } else {
          dirtyRef.current[key] = false;
          setFieldConflicts((prev) => (prev[key] !== undefined ? { ...prev, [key]: undefined } : prev));
        }
      }
    };

    syncField('title', liveTitle, draftRef.current.title, setDraftTitle);
    syncField('startTime', liveStart, draftRef.current.startTime, setDraftStart);
    syncField('endTime', liveEnd, draftRef.current.endTime, setDraftEnd);
    syncField('notes', liveNotes, draftRef.current.notes, setDraftNotes);

    if (!dirtyRef.current.date && draftRef.current.date !== liveDate) {
      setDraftDate(liveDate);
      baseRef.current.date = liveDate;
    }
    reportDirty();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id, task.title, task.date, task.startTime, task.endTime, task.notes]);

  const markSavedFlash = () => {
    setSavedFlag('saved');
    window.setTimeout(() => setSavedFlag('idle'), 1800);
  };

  const commitTitle = (forceResolve = false) => {
    if (!forceResolve && !dirtyRef.current.title) return;
    if (!forceResolve && fieldConflicts.title !== undefined) return;
    const trimmed = draftTitle.trim();
    if (!trimmed) {
      setDraftTitle(task.title);
      dirtyRef.current.title = false;
      setFieldConflicts((prev) => ({ ...prev, title: undefined }));
      reportDirty();
      return;
    }
    dirtyRef.current.title = false;
    baseRef.current.title = trimmed;
    setFieldConflicts((prev) => ({ ...prev, title: undefined }));
    reportDirty();
    if (trimmed !== task.title) {
      onUpdate(task.id, { title: trimmed });
      markSavedFlash();
    }
  };

  const commitNotes = (forceResolve = false) => {
    if (!forceResolve && !dirtyRef.current.notes) return;
    if (!forceResolve && fieldConflicts.notes !== undefined) return;
    dirtyRef.current.notes = false;
    baseRef.current.notes = draftNotes;
    setFieldConflicts((prev) => ({ ...prev, notes: undefined }));
    reportDirty();
    if (draftNotes !== (task.notes || '')) {
      onUpdate(task.id, { notes: draftNotes });
      markSavedFlash();
    }
  };

  const commitDate = (nextDate: string) => {
    setDraftDate(nextDate);
    dirtyRef.current.date = false;
    baseRef.current.date = nextDate;
    reportDirty();
    if (nextDate && nextDate !== task.date) {
      onUpdate(task.id, { date: nextDate });
      markSavedFlash();
    }
  };

  const commitTimeField = (field: 'startTime' | 'endTime', forceResolve = false) => {
    if (!forceResolve && !dirtyRef.current[field]) return;
    if (!forceResolve && fieldConflicts[field] !== undefined) return;
    const effStart = field === 'startTime' ? draftStart : task.startTime || draftStart;
    const effEnd = field === 'endTime' ? draftEnd : task.endTime || draftEnd;

    if (effStart && effEnd) {
      const dur = computeDurationMinutes(effStart, effEnd);
      if (dur === null || dur < 5) {
        setTimeError('Конец должен быть позже начала хотя бы на 5 мин');
        return;
      }
    }
    setTimeError(null);
    dirtyRef.current[field] = false;
    setFieldConflicts((prev) => ({ ...prev, [field]: undefined }));
    reportDirty();

    if (field === 'startTime') {
      baseRef.current.startTime = draftStart;
      if (draftStart !== (task.startTime || '')) {
        onUpdate(task.id, { startTime: draftStart || undefined });
        markSavedFlash();
      }
    } else {
      baseRef.current.endTime = draftEnd;
      if (draftEnd !== (task.endTime || '')) {
        onUpdate(task.id, { endTime: draftEnd || undefined });
        markSavedFlash();
      }
    }
  };

  const applyDurationMins = (mins: number) => {
    const start = draftStart || task.startTime || '10:00';
    const iv = computeTimeInterval(draftDate || task.date, start, mins);
    if (!iv) return;
    setDraftStart(iv.startTime);
    setDraftEnd(iv.endTime);
    setTimeError(null);
    dirtyRef.current.startTime = false;
    dirtyRef.current.endTime = false;
    baseRef.current.startTime = iv.startTime;
    baseRef.current.endTime = iv.endTime;
    setFieldConflicts((prev) => ({ ...prev, startTime: undefined, endTime: undefined }));
    reportDirty();
    onUpdate(task.id, { startTime: iv.startTime, endTime: iv.endTime });
    markSavedFlash();
  };

  const acceptExternalField = (field: 'title' | 'startTime' | 'endTime' | 'notes') => {
    if (field === 'title') {
      setDraftTitle(task.title);
      baseRef.current.title = task.title;
    } else if (field === 'startTime') {
      const s = task.startTime || '';
      setDraftStart(s);
      baseRef.current.startTime = s;
    } else if (field === 'endTime') {
      const en = task.endTime || '';
      setDraftEnd(en);
      baseRef.current.endTime = en;
    } else {
      const nt = task.notes || '';
      setDraftNotes(nt);
      baseRef.current.notes = nt;
    }
    dirtyRef.current[field] = false;
    setFieldConflicts((prev) => ({ ...prev, [field]: undefined }));
    setTimeError(null);
    reportDirty();
  };

  const handleAddSubtask = (e: React.FormEvent) => {
    e.preventDefault();
    const t = newSubtask.trim();
    if (!t) return;
    onUpdate(task.id, {
      subtasks: [
        ...task.subtasks,
        { id: `sub-${Date.now().toString(36)}`, title: t, done: false },
      ],
    });
    setNewSubtask('');
    markSavedFlash();
  };

  const today = todayISO();
  const tomorrow = addDaysISO(today, 1);
  const currentDur = computeDurationMinutes(draftStart, draftEnd);
  const isOvernight =
    Boolean(draftStart && draftEnd) &&
    (draftEnd < draftStart);
  const isThisTaskActive = focusTimer.activeTaskId === task.id;
  const displaySec = isThisTaskActive ? focusTimer.remainingSec : focusTimer.presetMins * 60;
  const isRunningThis = isThisTaskActive && focusTimer.running;
  const mm = String(Math.floor(displaySec / 60)).padStart(2, '0');
  const ss = String(displaySec % 60).padStart(2, '0');

  const activeConflicts = (['title', 'startTime', 'endTime', 'notes'] as const).filter(
    (f) => fieldConflicts[f] !== undefined
  );

  const dateLabel =
    draftDate === today ? 'Сегодня' : draftDate === tomorrow ? 'Завтра' : formatShortDateRu(draftDate);

  return (
    <div className="flex flex-col gap-5 h-full">
      {/* Header: checkbox + editable title + close */}
      <div className="flex items-start gap-2">
        <button
          type="button"
          onClick={() => onToggleDone(task.id)}
          aria-label={task.done ? 'Снять отметку' : 'Отметить выполненным'}
          aria-pressed={task.done}
          className="-ml-2 -mt-1.5 min-h-[44px] min-w-[44px] h-11 w-11 shrink-0 flex items-center justify-center rounded-full active:bg-[var(--bg-subtle)] transition-colors"
        >
          <span
            className={`w-[22px] h-[22px] rounded-full border-[1.5px] flex items-center justify-center transition-colors ${
              task.done
                ? 'bg-[var(--ok)] border-[var(--ok)] text-white'
                : 'border-[var(--ctrl-border)] bg-transparent'
            }`}
          >
            {task.done && <Check className="w-3.5 h-3.5" strokeWidth={2.5} />}
          </span>
        </button>

        <input
          type="text"
          aria-label="Название задачи"
          value={draftTitle}
          onChange={(e) => {
            const v = e.target.value;
            setDraftTitle(v);
            dirtyRef.current.title = v !== baseRef.current.title;
            reportDirty();
          }}
          onBlur={() => commitTitle(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
          className="flex-1 min-w-0 bg-transparent text-[20px] leading-7 font-semibold tracking-tight text-[var(--text)] focus:outline-none border-b border-transparent focus:border-[var(--accent)] pb-0.5"
        />

        {showInlineClose && (
          <button
            type="button"
            onClick={() => {
              commitTitle(false);
              commitNotes(false);
              onClose();
            }}
            aria-label="Закрыть редактор"
            className="-mr-2 -mt-1.5 min-h-[44px] min-w-[44px] h-11 w-11 shrink-0 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] transition-colors"
          >
            <X className="w-4 h-4" strokeWidth={1.75} />
          </button>
        )}
      </div>

      {/* Multi-tab conflict alerts */}
      {activeConflicts.length > 0 && (
        <div
          role="alert"
          className="rounded-[12px] bg-[var(--warn-soft)] border border-[var(--warn)]/40 p-3 space-y-2 text-[13px] text-[var(--text)]"
        >
          {activeConflicts.map((field) => {
            const label =
              field === 'title'
                ? 'Название'
                : field === 'startTime'
                ? 'Начало'
                : field === 'endTime'
                ? 'Конец'
                : 'Заметка';
            return (
              <div key={field} className="space-y-1.5">
                <p className="font-medium text-[var(--warn)]">
                  Конфликт поля «{label}»: сохранено «{fieldConflicts[field]}»
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      field === 'title'
                        ? commitTitle(true)
                        : field === 'notes'
                        ? commitNotes(true)
                        : commitTimeField(field, true)
                    }
                    className="min-h-[40px] px-3 rounded-[9px] bg-[var(--accent)] text-[var(--accent-ink)] text-[12.5px] font-medium"
                  >
                    Оставить мой ввод
                  </button>
                  <button
                    type="button"
                    onClick={() => acceptExternalField(field)}
                    className="min-h-[40px] px-3 rounded-[9px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text)] text-[12.5px] font-medium"
                  >
                    Принять новую версию
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Natural borderless note field (Apple Notes feel) */}
      <textarea
        rows={2}
        aria-label="Заметка"
        placeholder="Добавить заметку..."
        value={draftNotes}
        onChange={(e) => {
          const v = e.target.value;
          setDraftNotes(v);
          dirtyRef.current.notes = v !== baseRef.current.notes;
          reportDirty();
        }}
        onBlur={() => commitNotes(false)}
        className="w-full bg-transparent text-[15px] leading-6 text-[var(--text-secondary)] placeholder:text-[var(--text-tertiary)] focus:text-[var(--text)] focus:outline-none resize-none"
      />

      {/* Checklist subtasks */}
      <div className="space-y-1">
        {task.subtasks.map((st) => (
          <div key={st.id} className="flex items-center gap-1 min-h-[38px]">
            <button
              type="button"
              onClick={() =>
                onUpdate(task.id, {
                  subtasks: task.subtasks.map((item) =>
                    item.id === st.id ? { ...item, done: !item.done } : item
                  ),
                })
              }
              className="flex-1 min-w-0 flex items-center gap-2.5 text-left py-1 min-h-[36px]"
            >
              <span
                className={`w-[18px] h-[18px] rounded-[5px] border-[1.5px] flex items-center justify-center shrink-0 transition-colors ${
                  st.done
                    ? 'bg-[var(--ok)] border-[var(--ok)] text-white'
                    : 'border-[var(--ctrl-border)]'
                }`}
              >
                {st.done && <Check className="w-3 h-3" strokeWidth={2.5} />}
              </span>
              <span
                className={`text-[14.5px] leading-snug ${
                  st.done ? 'line-through text-[var(--text-tertiary)]' : 'text-[var(--text)]'
                }`}
              >
                {st.title}
              </span>
            </button>
            <button
              type="button"
              onClick={() =>
                onUpdate(task.id, {
                  subtasks: task.subtasks.filter((item) => item.id !== st.id),
                })
              }
              aria-label={`Удалить шаг «${st.title}»`}
              className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--terra)] transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
            </button>
          </div>
        ))}

        <form onSubmit={handleAddSubtask} className="flex items-center gap-2 pt-0.5">
          <Plus className="w-4 h-4 text-[var(--text-tertiary)] shrink-0" strokeWidth={1.75} />
          <input
            type="text"
            aria-label="Добавить шаг"
            placeholder="Добавить шаг"
            value={newSubtask}
            onChange={(e) => setNewSubtask(e.target.value)}
            className="flex-1 min-w-0 bg-transparent text-[14.5px] text-[var(--text)] placeholder:text-[var(--text-tertiary)] focus:outline-none py-1.5"
          />
          {newSubtask.trim() && (
            <button
              type="submit"
              className="min-h-[34px] px-2.5 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] text-[13px] font-medium"
            >
              Добавить
            </button>
          )}
        </form>
      </div>

      {/* Properties list (Apple Reminders clean hairline rows) */}
      <div className="border-y border-[var(--border)] divide-y divide-[var(--border)] text-[14.5px]">
        <div className="flex items-center justify-between gap-2 py-2.5 min-h-[44px]">
          <span className="text-[var(--text-secondary)]">Дата</span>
          <div className="flex items-center gap-1.5">
            <span className="text-[13px] text-[var(--text-tertiary)] mr-1">{dateLabel}</span>
            <input
              type="date"
              aria-label="Дата"
              value={draftDate}
              onChange={(e) => {
                if (e.target.value) commitDate(e.target.value);
              }}
              className="rounded-lg bg-[var(--bg)] border border-[var(--border-strong)] px-2 py-1 text-[13.5px] tabular-nums text-[var(--text)]"
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 py-2.5 min-h-[44px]">
          <span className="text-[var(--text-secondary)]">Время</span>
          <div className="flex items-center gap-1.5 tabular-nums">
            <input
              type="time"
              aria-label="Начало"
              value={draftStart}
              onChange={(e) => {
                const v = e.target.value;
                setDraftStart(v);
                dirtyRef.current.startTime = v !== baseRef.current.startTime;
                reportDirty();
              }}
              onBlur={() => commitTimeField('startTime', false)}
              className="rounded-lg bg-[var(--bg)] border border-[var(--border-strong)] px-2 py-1 text-[14px] text-[var(--text)]"
            />
            <span className="text-[var(--text-tertiary)]">—</span>
            <input
              type="time"
              aria-label="Конец"
              value={draftEnd}
              onChange={(e) => {
                const v = e.target.value;
                setDraftEnd(v);
                dirtyRef.current.endTime = v !== baseRef.current.endTime;
                reportDirty();
              }}
              onBlur={() => commitTimeField('endTime', false)}
              className="rounded-lg bg-[var(--bg)] border border-[var(--border-strong)] px-2 py-1 text-[14px] text-[var(--text)]"
            />
          </div>
        </div>

        <div className="py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[var(--text-secondary)]">Длительность</span>
            <span className="tabular-nums font-medium text-[var(--text)]">
              {currentDur ? formatDurationRu(currentDur) : '—'}
              {isOvernight ? ' (+1 дн.)' : ''}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {DURATION_CHIPS.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => applyDurationMins(m)}
                className={`min-h-[32px] px-2.5 rounded-full text-[12.5px] font-medium tabular-nums transition-colors ${
                  currentDur === m
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                {m} м
              </button>
            ))}
          </div>
        </div>

        {timeError && (
          <p role="alert" className="py-2 text-[13px] font-medium text-[var(--terra)]">
            {timeError}
          </p>
        )}

        <div className="py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[var(--text-secondary)]">Категория</span>
            <button
              type="button"
              onClick={() => onToggleStar(task.id)}
              aria-pressed={Boolean(task.starred)}
              className={`min-h-[32px] px-2.5 rounded-full text-[12.5px] font-medium inline-flex items-center gap-1 transition-colors ${
                task.starred
                  ? 'bg-[var(--warn-soft)] text-[var(--warn)]'
                  : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
              }`}
            >
              <Star
                className={`w-3.5 h-3.5 ${task.starred ? 'fill-current' : ''}`}
                strokeWidth={1.75}
              />
              <span>Главное</span>
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {TAGS.map((tg) => (
              <button
                key={tg}
                type="button"
                aria-pressed={task.tag === tg}
                onClick={() => {
                  onUpdate(task.id, { tag: tg });
                  markSavedFlash();
                }}
                className={`min-h-[34px] px-3 rounded-full text-[13px] font-medium transition-colors ${
                  task.tag === tg
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                {tg}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 py-2.5 min-h-[42px]">
          <span className="text-[var(--text-secondary)]">Уведомление</span>
          <span className="text-[13.5px] text-[var(--text-tertiary)]">
            {hasCloudConfig ? 'Telegram · за 1 ч (авто)' : 'Локально'}
          </span>
        </div>
      </div>

      {/* Focus timer block with 10/25/45 presets (never resets an active session) */}
      <div className="rounded-[14px] bg-[var(--bg)] border border-[var(--border)] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[13.5px] font-medium text-[var(--text-secondary)]">Фокус</span>
            {(task.focusMinutes || 0) > 0 && (
              <span className="text-[12px] tabular-nums px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                {formatDurationRu(task.focusMinutes || 0)}
              </span>
            )}
          </div>
          <div className="inline-flex rounded-[9px] bg-[var(--bg-subtle)] p-[2px] gap-0.5">
            {([10, 25, 45] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={focusTimer.presetMins === m}
                onClick={() => focusTimer.selectPreset(m)}
                className={`min-h-[30px] px-2.5 rounded-[7px] text-[12.5px] font-medium tabular-nums transition-colors ${
                  focusTimer.presetMins === m
                    ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                {m} м
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3">
          <span className="font-mono-num text-[28px] font-semibold tracking-tight text-[var(--text)]">
            {mm}:{ss}
          </span>
          <div className="flex items-center gap-1.5">
            {isThisTaskActive && (
              <button
                type="button"
                onClick={() => focusTimer.reset(focusTimer.presetMins)}
                aria-label="Сбросить таймер"
                className="min-h-[40px] min-w-[40px] rounded-[10px] bg-[var(--bg-subtle)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text)]"
              >
                <RotateCcw className="w-4 h-4" strokeWidth={1.75} />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                focusTimer.toggleForTask(task.id, draftTitle.trim() || task.title);
                if (!isRunningThis) onOpenFocusMode?.();
              }}
              className="min-h-[40px] px-4 rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] text-[14px] font-medium inline-flex items-center gap-1.5 active:scale-[0.98] transition-transform"
            >
              {isRunningThis ? (
                <Pause className="w-4 h-4" strokeWidth={1.75} />
              ) : (
                <Play className="w-4 h-4" strokeWidth={1.75} />
              )}
              <span>{isRunningThis ? 'Пауза' : 'Начать фокус'}</span>
            </button>
          </div>
        </div>

        {focusTimer.focusDoneBanner && isThisTaskActive && (
          <div className="flex items-center gap-2 rounded-[10px] bg-[var(--ok-soft)] px-3 py-2 text-[13px] text-[var(--ok)]">
            <CheckCircle2 className="w-4 h-4 shrink-0" strokeWidth={1.75} />
            <span>Сессия фокуса завершена</span>
          </div>
        )}
      </div>

      {/* Footer actions (Delete safely tucked into overflow menu) */}
      <div className="mt-auto pt-3 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              onDefer(task.id, 'tomorrow');
              onClose();
            }}
            className="min-h-[40px] px-3 rounded-[10px] bg-[var(--bg-subtle)] text-[13.5px] font-medium text-[var(--text)] inline-flex items-center gap-1.5"
          >
            <ArrowRight className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>На завтра</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onDefer(task.id, 'inbox');
              onClose();
            }}
            className="min-h-[40px] px-3 rounded-[10px] text-[13.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] inline-flex items-center gap-1.5"
          >
            <Inbox className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>Во входящие</span>
          </button>
        </div>

        <div className="relative flex items-center gap-2">
          <span className="text-[12.5px] text-[var(--text-tertiary)] inline-flex items-center gap-1.5">
            <span className={`w-1.5 h-1.5 rounded-full ${savedFlag === 'saved' ? 'bg-[var(--ok)]' : 'bg-[var(--border-strong)]'}`} />
            {savedFlag === 'saved' ? 'Сохранено' : 'Автосохранение'}
          </span>
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            aria-label="Дополнительные действия"
            aria-expanded={moreOpen}
            className="min-h-[40px] min-w-[40px] rounded-[10px] flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
          >
            <MoreHorizontal className="w-4 h-4" strokeWidth={1.75} />
          </button>
          {moreOpen && (
            <div
              role="menu"
              className="absolute right-0 bottom-11 z-20 min-w-[176px] rounded-[12px] bg-[var(--bg-elevated)] shadow-pop p-1.5"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreOpen(false);
                  onDelete(task.id);
                  onClose();
                }}
                className="w-full min-h-[40px] px-3 rounded-[8px] text-[13.5px] font-medium text-[var(--terra)] hover:bg-[var(--terra-soft)] flex items-center gap-2"
              >
                <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                <span>Удалить задачу</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
