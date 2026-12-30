import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Inbox,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Star,
  Trash2,
} from 'lucide-react';
import { ScheduledTask, TaskTag } from '../types';
import { formatDurationRu, timeToMinutes } from '../lib/dates';
import { FocusTimerController } from '../hooks/useFocusTimer';
import { BottomSheet } from './BottomSheet';

const TAGS: TaskTag[] = ['Учёба', 'Быт', 'Зал', 'Личное'];

interface TaskSheetProps {
  task: ScheduledTask | null;
  focusTimer: FocusTimerController;
  onClose: () => void;
  onUpdate: (taskId: string, patch: Partial<ScheduledTask>) => void;
  onToggleDone: (taskId: string) => void;
  onToggleStar: (taskId: string) => void;
  onDefer: (taskId: string, target: 'tomorrow' | 'inbox') => void;
  onDelete: (taskId: string) => void;
}

export const TaskSheet: React.FC<TaskSheetProps> = ({
  task,
  focusTimer,
  onClose,
  onUpdate,
  onToggleDone,
  onToggleStar,
  onDefer,
  onDelete,
}) => {
  const [newSubtask, setNewSubtask] = useState('');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftStart, setDraftStart] = useState('16:00');
  const [draftEnd, setDraftEnd] = useState('17:00');
  const [timeError, setTimeError] = useState<string | null>(null);
  const [fieldConflicts, setFieldConflicts] = useState<{
    title?: string;
    startTime?: string;
    endTime?: string;
  }>({});
  const dirtyRef = useRef({ title: false, startTime: false, endTime: false });
  const baseRef = useRef({ title: '', startTime: '16:00', endTime: '17:00' });
  const draftRef = useRef({ title: '', startTime: '16:00', endTime: '17:00' });
  draftRef.current = { title: draftTitle, startTime: draftStart, endTime: draftEnd };

  useEffect(() => {
    if (!task) return;
    const nextStart = task.startTime || '16:00';
    const nextEnd = task.endTime || '17:00';
    setDraftTitle(task.title);
    setDraftStart(nextStart);
    setDraftEnd(nextEnd);
    baseRef.current = { title: task.title, startTime: nextStart, endTime: nextEnd };
    dirtyRef.current = { title: false, startTime: false, endTime: false };
    setFieldConflicts({});
    setTimeError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id]);

  // D01: Sync untouched fields from live task updates; surface conflict on concurrent same-field edits
  useEffect(() => {
    if (!task) return;
    const liveTitle = task.title;
    const liveStart = task.startTime || '16:00';
    const liveEnd = task.endTime || '17:00';

    if (!dirtyRef.current.title) {
      if (draftRef.current.title !== liveTitle) setDraftTitle(liveTitle);
      baseRef.current.title = liveTitle;
      setFieldConflicts((prev) => (prev.title !== undefined ? { ...prev, title: undefined } : prev));
    } else if (liveTitle !== baseRef.current.title) {
      baseRef.current.title = liveTitle;
      if (liveTitle !== draftRef.current.title.trim()) {
        setFieldConflicts((prev) => ({ ...prev, title: liveTitle }));
      } else {
        dirtyRef.current.title = false;
        setFieldConflicts((prev) => (prev.title !== undefined ? { ...prev, title: undefined } : prev));
      }
    }

    if (!dirtyRef.current.startTime) {
      if (draftRef.current.startTime !== liveStart) setDraftStart(liveStart);
      baseRef.current.startTime = liveStart;
      setFieldConflicts((prev) =>
        prev.startTime !== undefined ? { ...prev, startTime: undefined } : prev
      );
    } else if (liveStart !== baseRef.current.startTime) {
      baseRef.current.startTime = liveStart;
      if (liveStart !== draftRef.current.startTime) {
        setFieldConflicts((prev) => ({ ...prev, startTime: liveStart }));
      } else {
        dirtyRef.current.startTime = false;
        setFieldConflicts((prev) =>
          prev.startTime !== undefined ? { ...prev, startTime: undefined } : prev
        );
      }
    }

    if (!dirtyRef.current.endTime) {
      if (draftRef.current.endTime !== liveEnd) setDraftEnd(liveEnd);
      baseRef.current.endTime = liveEnd;
      setFieldConflicts((prev) =>
        prev.endTime !== undefined ? { ...prev, endTime: undefined } : prev
      );
    } else if (liveEnd !== baseRef.current.endTime) {
      baseRef.current.endTime = liveEnd;
      if (liveEnd !== draftRef.current.endTime) {
        setFieldConflicts((prev) => ({ ...prev, endTime: liveEnd }));
      } else {
        dirtyRef.current.endTime = false;
        setFieldConflicts((prev) =>
          prev.endTime !== undefined ? { ...prev, endTime: undefined } : prev
        );
      }
    }
  }, [task?.id, task?.title, task?.startTime, task?.endTime]);

  if (!task) return null;

  const isThisTaskActive = focusTimer.activeTaskId === task.id;
  const displaySec = isThisTaskActive ? focusTimer.remainingSec : focusTimer.presetMins * 60;
  const isRunningThis = isThisTaskActive && focusTimer.running;

  const mm = String(Math.floor(displaySec / 60)).padStart(2, '0');
  const ss = String(displaySec % 60).padStart(2, '0');

  const commitTitle = (forceResolve = false) => {
    if (!forceResolve && !dirtyRef.current.title) return;
    if (!forceResolve && fieldConflicts.title !== undefined) return;
    const trimmed = draftTitle.trim();
    if (!trimmed) {
      setDraftTitle(task.title);
      dirtyRef.current.title = false;
      setFieldConflicts((prev) => ({ ...prev, title: undefined }));
      return;
    }
    dirtyRef.current.title = false;
    baseRef.current.title = trimmed;
    setFieldConflicts((prev) => ({ ...prev, title: undefined }));
    if (trimmed !== task.title) {
      onUpdate(task.id, { title: trimmed });
    }
  };

  const commitTimeField = (field: 'startTime' | 'endTime', forceResolve = false) => {
    if (!forceResolve && !dirtyRef.current[field]) return;
    if (!forceResolve && fieldConflicts[field] !== undefined) return;
    const effectiveStart = field === 'startTime' ? draftStart : task.startTime || draftStart;
    const effectiveEnd = field === 'endTime' ? draftEnd : task.endTime || draftEnd;
    const s = timeToMinutes(effectiveStart);
    const en = timeToMinutes(effectiveEnd);
    if (s === null || en === null || en <= s) {
      setTimeError('Конец слота должен быть позже начала');
      return;
    }
    setTimeError(null);
    dirtyRef.current[field] = false;
    setFieldConflicts((prev) => ({ ...prev, [field]: undefined }));
    if (field === 'startTime') {
      baseRef.current.startTime = draftStart;
      if (draftStart !== task.startTime) {
        onUpdate(task.id, { startTime: draftStart });
      }
    } else {
      baseRef.current.endTime = draftEnd;
      if (draftEnd !== task.endTime) {
        onUpdate(task.id, { endTime: draftEnd });
      }
    }
  };

  const acceptExternalField = (field: 'title' | 'startTime' | 'endTime') => {
    if (field === 'title') {
      setDraftTitle(task.title);
      baseRef.current.title = task.title;
      dirtyRef.current.title = false;
    } else if (field === 'startTime') {
      const nextS = task.startTime || '16:00';
      setDraftStart(nextS);
      baseRef.current.startTime = nextS;
      dirtyRef.current.startTime = false;
    } else {
      const nextE = task.endTime || '17:00';
      setDraftEnd(nextE);
      baseRef.current.endTime = nextE;
      dirtyRef.current.endTime = false;
    }
    setFieldConflicts((prev) => ({ ...prev, [field]: undefined }));
    setTimeError(null);
  };

  const activeConflicts = (['title', 'startTime', 'endTime'] as const).filter(
    (f) => fieldConflicts[f] !== undefined
  );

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
  };

  return (
    <BottomSheet open={Boolean(task)} onClose={onClose} title="Детали слота и фокус">
      <div className="space-y-4">
        {/* Title & completion */}
        <div className="flex items-start gap-2">
          <button
            type="button"
            onClick={() => onToggleDone(task.id)}
            aria-label={task.done ? 'Снять отметку' : 'Отметить выполненным'}
            className="-ml-2 -mt-1.5 min-h-[44px] min-w-[44px] h-11 w-11 shrink-0 flex items-center justify-center rounded-xl active:bg-[var(--bg-subtle)] transition-colors"
          >
            <span
              className={`h-6 w-6 rounded-full border flex items-center justify-center transition-colors ${
                task.done
                  ? 'bg-[var(--ok)] border-[var(--ok)] text-white'
                  : 'border-[var(--border-strong)] bg-transparent'
              }`}
            >
              {task.done && <Check className="w-3.5 h-3.5" strokeWidth={2.5} />}
            </span>
          </button>
          <input
            type="text"
            value={draftTitle}
            onChange={(e) => {
              const v = e.target.value;
              setDraftTitle(v);
              dirtyRef.current.title = v !== baseRef.current.title;
            }}
            onBlur={() => commitTitle(false)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            className="w-full bg-transparent font-medium text-[var(--text)] focus:outline-none border-b border-transparent focus:border-[var(--border-strong)] pb-1"
          />
        </div>

        {/* Time & Tag row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-2 text-[14px] font-mono-num">
            <input
              type="time"
              value={draftStart}
              onChange={(e) => {
                const v = e.target.value;
                setDraftStart(v);
                dirtyRef.current.startTime = v !== baseRef.current.startTime;
              }}
              onBlur={() => commitTimeField('startTime', false)}
              className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)]"
            />
            <span className="text-[var(--text-tertiary)]">—</span>
            <input
              type="time"
              value={draftEnd}
              onChange={(e) => {
                const v = e.target.value;
                setDraftEnd(v);
                dirtyRef.current.endTime = v !== baseRef.current.endTime;
              }}
              onBlur={() => commitTimeField('endTime', false)}
              className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)]"
            />
          </div>

          <div className="flex items-center gap-1 flex-wrap">
            <button
              type="button"
              onClick={() => onToggleStar(task.id)}
              className={`px-2.5 py-1.5 rounded-lg text-[12px] font-medium flex items-center gap-1 transition-colors ${
                task.starred
                  ? 'bg-[var(--warn-soft)] text-[var(--warn)]'
                  : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
              }`}
            >
              <Star
                className={`w-3.5 h-3.5 ${task.starred ? 'fill-current' : ''}`}
                strokeWidth={1.75}
              />
              <span>Фокус</span>
            </button>
            {TAGS.map((tg) => (
              <button
                key={tg}
                type="button"
                onClick={() => onUpdate(task.id, { tag: tg })}
                className={`px-2.5 py-1.5 rounded-lg text-[12px] font-medium transition-colors ${
                  task.tag === tg
                    ? 'bg-[var(--accent)] text-white'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                }`}
              >
                {tg}
              </button>
            ))}
          </div>
        </div>
        {timeError && (
          <p className="text-[12.5px] text-[var(--terra)] font-medium -mt-2">{timeError}</p>
        )}
        {activeConflicts.length > 0 && (
          <div
            role="alert"
            className="rounded-xl border border-[var(--warn)] bg-[var(--warn-soft)] px-3 py-2.5 space-y-2 text-[12.5px] text-[var(--text)]"
          >
            {activeConflicts.map((field) => {
              const label =
                field === 'title' ? 'Название' : field === 'startTime' ? 'Начало' : 'Конец';
              return (
                <div key={field} className="space-y-1.5">
                  <p className="font-medium text-[var(--warn)]">
                    Конфликт поля «{label}»: в другой вкладке сохранено «{fieldConflicts[field]}»
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        field === 'title' ? commitTitle(true) : commitTimeField(field, true)
                      }
                      className="min-h-[44px] px-3 py-2 rounded-lg bg-[var(--accent)] text-white text-[12px] font-medium"
                    >
                      Оставить мой ввод
                    </button>
                    <button
                      type="button"
                      onClick={() => acceptExternalField(field)}
                      className="min-h-[44px] px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text)] text-[12px] font-medium"
                    >
                      Принять новую версию
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Shared Global Focus Timer */}
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-4">
          <div className="flex items-center justify-between mb-3 gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                Фокус-таймер
              </span>
              {(task.focusMinutes || 0) > 0 && (
                <span className="font-mono-num text-[11.5px] px-2 py-0.5 rounded-md bg-[var(--accent-soft)] text-[var(--accent)]">
                  Факт: {formatDurationRu(task.focusMinutes || 0)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-[var(--bg-subtle)] p-1">
              {([10, 25, 45] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => focusTimer.reset(m)}
                  className={`font-mono-num px-2.5 py-1 rounded-md text-[12px] font-medium transition-colors ${
                    focusTimer.presetMins === m
                      ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {m}м
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="font-mono-num text-[32px] font-semibold tracking-tight text-[var(--text)]">
              {mm}:{ss}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => focusTimer.reset(focusTimer.presetMins)}
                aria-label="Сбросить таймер"
                className="h-11 w-11 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] flex items-center justify-center text-[var(--text-secondary)] active:scale-95 transition-transform"
              >
                <RotateCcw className="w-4 h-4" strokeWidth={1.75} />
              </button>
              <button
                type="button"
                onClick={() => focusTimer.toggleForTask(task.id, draftTitle.trim() || task.title)}
                className="h-11 px-4 rounded-xl bg-[var(--accent)] text-white font-medium text-[14px] flex items-center gap-2 active:scale-95 transition-transform"
              >
                {isRunningThis ? (
                  <Pause className="w-4 h-4" strokeWidth={1.75} />
                ) : (
                  <Play className="w-4 h-4" strokeWidth={1.75} />
                )}
                {isRunningThis ? 'Пауза' : 'Фокус'}
              </button>
            </div>
          </div>

          {focusTimer.focusDoneBanner && isThisTaskActive && (
            <div className="mt-3 flex items-center gap-2 rounded-xl bg-[var(--ok-soft)] px-3 py-2 text-[13px] text-[var(--ok)]">
              <CheckCircle2 className="w-4 h-4 shrink-0" strokeWidth={1.75} />
              <span>Слот завершён — привычка «1 фокус-слот без телефона» отмечена</span>
            </div>
          )}
        </div>

        {/* Subtasks */}
        <div>
          <div className="text-[13px] font-medium text-[var(--text-secondary)] mb-2">
            Шаги ({task.subtasks.filter((s) => s.done).length}/{task.subtasks.length})
          </div>
          <div className="space-y-2">
            {task.subtasks.map((st) => (
              <div
                key={st.id}
                className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg)] px-3 py-2 border border-[var(--border)]"
              >
                <button
                  type="button"
                  onClick={() =>
                    onUpdate(task.id, {
                      subtasks: task.subtasks.map((item) =>
                        item.id === st.id ? { ...item, done: !item.done } : item
                      ),
                    })
                  }
                  className="flex items-center gap-2.5 text-left flex-1 min-h-[32px]"
                >
                  <span
                    className={`h-5 w-5 rounded-md border flex items-center justify-center shrink-0 ${
                      st.done
                        ? 'bg-[var(--ok)] border-[var(--ok)] text-white'
                        : 'border-[var(--border-strong)]'
                    }`}
                  >
                    {st.done && <Check className="w-3 h-3" strokeWidth={2.5} />}
                  </span>
                  <span
                    className={`text-[14px] ${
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
                  aria-label="Удалить шаг"
                  className="h-9 w-9 rounded-lg flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--terra)] transition-colors"
                >
                  <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                </button>
              </div>
            ))}
          </div>

          <form onSubmit={handleAddSubtask} className="mt-2 flex gap-2">
            <input
              type="text"
              placeholder="Добавить подзадачу..."
              value={newSubtask}
              onChange={(e) => setNewSubtask(e.target.value)}
              className="flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              aria-label="Добавить шаг"
              className="h-11 w-11 rounded-xl border border-[var(--border)] bg-[var(--bg)] flex items-center justify-center text-[var(--text-secondary)] active:bg-[var(--bg-subtle)] transition-colors"
            >
              <Plus className="w-4 h-4" strokeWidth={1.75} />
            </button>
          </form>
        </div>

        {/* Notes */}
        <div>
          <div className="text-[13px] font-medium text-[var(--text-secondary)] mb-2">Заметка</div>
          <textarea
            rows={2}
            placeholder="Комментарий, размеры, ссылки..."
            value={task.notes || ''}
            onChange={(e) => onUpdate(task.id, { notes: e.target.value })}
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)]"
          />
        </div>

        {/* Quick reschedule / delete */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--border)]">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onDefer(task.id, 'tomorrow');
                onClose();
              }}
              className="h-11 px-3 rounded-xl bg-[var(--bg-subtle)] text-[13px] font-medium text-[var(--text)] flex items-center gap-1.5 active:scale-95 transition-transform"
            >
              <ArrowRight className="w-4 h-4" strokeWidth={1.75} />
              На завтра
            </button>
            <button
              type="button"
              onClick={() => {
                onDefer(task.id, 'inbox');
                onClose();
              }}
              className="h-11 px-3 rounded-xl bg-[var(--bg-subtle)] text-[13px] font-medium text-[var(--text-secondary)] flex items-center gap-1.5 active:scale-95 transition-transform"
            >
              <Inbox className="w-4 h-4" strokeWidth={1.75} />
              Во входящие
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              onDelete(task.id);
              onClose();
            }}
            className="h-11 px-3 rounded-xl text-[13px] font-medium text-[var(--terra)] flex items-center gap-1.5 active:bg-[var(--terra-soft)] transition-colors"
          >
            <Trash2 className="w-4 h-4" strokeWidth={1.75} />
            Удалить
          </button>
        </div>
      </div>
    </BottomSheet>
  );
};
