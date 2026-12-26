import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Inbox,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { ScheduledTask, TaskTag } from '../types';
import { timeToMinutes } from '../lib/dates';
import { BottomSheet } from './BottomSheet';

const TAGS: TaskTag[] = ['Учёба', 'Быт', 'Зал', 'Личное'];

interface TaskSheetProps {
  task: ScheduledTask | null;
  onClose: () => void;
  onUpdate: (taskId: string, patch: Partial<ScheduledTask>) => void;
  onToggleDone: (taskId: string) => void;
  onDefer: (taskId: string, target: 'tomorrow' | 'inbox') => void;
  onDelete: (taskId: string) => void;
  onFocusCompleted: () => void;
}

function playGentleChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.16;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.14, start + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.75);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.8);
    });
  } catch {
    // Audio optional on restricted devices
  }
}

export const TaskSheet: React.FC<TaskSheetProps> = ({
  task,
  onClose,
  onUpdate,
  onToggleDone,
  onDefer,
  onDelete,
  onFocusCompleted,
}) => {
  const [newSubtask, setNewSubtask] = useState('');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftStart, setDraftStart] = useState('16:00');
  const [draftEnd, setDraftEnd] = useState('17:00');
  const [timeError, setTimeError] = useState<string | null>(null);
  const [presetMins, setPresetMins] = useState<10 | 25 | 45>(25);
  const [remainingSec, setRemainingSec] = useState(25 * 60);
  const [running, setRunning] = useState(false);
  const [focusDoneBanner, setFocusDoneBanner] = useState(false);
  const endTimestampRef = useRef<number | null>(null);
  const runningRef = useRef(false);
  const lastTaskIdRef = useRef<string | null>(null);

  useEffect(() => {
    runningRef.current = running;
  }, [running]);

  useEffect(() => {
    if (!task) return;
    setDraftTitle(task.title);
    setDraftStart(task.startTime || '16:00');
    setDraftEnd(task.endTime || '17:00');
    setTimeError(null);
    if (lastTaskIdRef.current !== task.id) {
      lastTaskIdRef.current = task.id;
      if (!runningRef.current) {
        setRemainingSec(presetMins * 60);
        setFocusDoneBanner(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id]);

  // Wall-clock accurate timer (survives iPhone screen lock!)
  useEffect(() => {
    if (!running) return;
    const tick = () => {
      if (!endTimestampRef.current) return;
      const left = Math.max(0, Math.round((endTimestampRef.current - Date.now()) / 1000));
      setRemainingSec(left);
      if (left <= 0) {
        endTimestampRef.current = null;
        setRunning(false);
        setFocusDoneBanner(true);
        playGentleChime();
        onFocusCompleted();
      }
    };
    const id = window.setInterval(tick, 500);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [running, onFocusCompleted]);

  if (!task) return null;

  const toggleTimer = () => {
    if (running) {
      if (endTimestampRef.current) {
        setRemainingSec(Math.max(0, Math.round((endTimestampRef.current - Date.now()) / 1000)));
      }
      endTimestampRef.current = null;
      setRunning(false);
    } else {
      const startFrom = remainingSec > 0 ? remainingSec : presetMins * 60;
      setRemainingSec(startFrom);
      endTimestampRef.current = Date.now() + startFrom * 1000;
      setFocusDoneBanner(false);
      setRunning(true);
    }
  };

  const resetTimer = (mins: 10 | 25 | 45 = presetMins) => {
    endTimestampRef.current = null;
    setRunning(false);
    setPresetMins(mins);
    setRemainingSec(mins * 60);
    setFocusDoneBanner(false);
  };

  const mm = String(Math.floor(remainingSec / 60)).padStart(2, '0');
  const ss = String(remainingSec % 60).padStart(2, '0');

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

  const commitTitle = () => {
    const trimmed = draftTitle.trim();
    if (!trimmed) {
      setDraftTitle(task.title);
      return;
    }
    if (trimmed !== task.title) {
      onUpdate(task.id, { title: trimmed });
    }
  };

  const commitTimes = (nextStart: string, nextEnd: string) => {
    const s = timeToMinutes(nextStart);
    const en = timeToMinutes(nextEnd);
    if (s === null || en === null || en <= s) {
      setTimeError('Конец слота должен быть позже начала');
      return;
    }
    setTimeError(null);
    if (nextStart !== task.startTime || nextEnd !== task.endTime) {
      onUpdate(task.id, { startTime: nextStart, endTime: nextEnd });
    }
  };

  return (
    <BottomSheet open={Boolean(task)} onClose={onClose} title="Детали слота и фокус">
      <div className="space-y-4">
        {/* Title & completion */}
        <div className="flex items-start gap-3">
          <button
            type="button"
            onClick={() => onToggleDone(task.id)}
            className={`mt-1 h-6 w-6 shrink-0 rounded-full border flex items-center justify-center transition-colors ${
              task.done
                ? 'bg-[var(--ok)] border-[var(--ok)] text-white'
                : 'border-[var(--border-strong)] bg-transparent'
            }`}
          >
            {task.done && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
          </button>
          <input
            type="text"
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            className="w-full bg-transparent font-medium text-[var(--text)] focus:outline-none border-b border-transparent focus:border-[var(--border-strong)] pb-1"
          />
        </div>

        {/* Time & Tag row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1.5 text-[14px] tabular-nums">
            <input
              type="time"
              value={draftStart}
              onChange={(e) => setDraftStart(e.target.value)}
              onBlur={() => commitTimes(draftStart, draftEnd)}
              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
            />
            <span className="text-[var(--text-tertiary)]">—</span>
            <input
              type="time"
              value={draftEnd}
              onChange={(e) => setDraftEnd(e.target.value)}
              onBlur={() => commitTimes(draftStart, draftEnd)}
              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
            />
          </div>

          <div className="flex items-center gap-1">
            {TAGS.map((tg) => (
              <button
                key={tg}
                type="button"
                onClick={() => onUpdate(task.id, { tag: tg })}
                className={`px-2.5 py-1 rounded-full text-[12px] font-medium transition-colors ${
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
          <p className="text-[12px] text-[var(--terra)] font-medium -mt-2">{timeError}</p>
        )}

        {/* Built-in Focus Timer */}
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-3.5">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[12px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
              Фокус-таймер
            </span>
            <div className="flex items-center gap-1 rounded-lg bg-[var(--bg-subtle)] p-0.5">
              {([10, 25, 45] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => resetTimer(m)}
                  className={`px-2.5 py-1 rounded-md text-[12px] font-medium tabular-nums transition-colors ${
                    presetMins === m
                      ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {m} мин
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="text-[32px] font-semibold tracking-tight tabular-nums text-[var(--text)]">
              {mm}:{ss}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => resetTimer(presetMins)}
                aria-label="Сбросить таймер"
                className="h-11 w-11 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] flex items-center justify-center text-[var(--text-secondary)] active:scale-95 transition-transform"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={toggleTimer}
                className="h-11 px-4 rounded-xl bg-[var(--accent)] text-white font-medium text-[14px] flex items-center gap-2 active:scale-95 transition-transform"
              >
                {running ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                {running ? 'Пауза' : 'Фокус'}
              </button>
            </div>
          </div>

          {focusDoneBanner && (
            <div className="mt-2.5 flex items-center gap-2 rounded-xl bg-[var(--ok-soft)] px-3 py-2 text-[13px] text-[var(--ok)]">
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>Слот завершён — привычка «1 фокус-слот без телефона» отмечена.</span>
            </div>
          )}
        </div>

        {/* Subtasks */}
        <div>
          <div className="text-[12px] font-medium uppercase tracking-wider text-[var(--text-secondary)] mb-2">
            Шаги ({task.subtasks.filter((s) => s.done).length}/{task.subtasks.length})
          </div>
          <div className="space-y-1.5">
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
                  className="flex items-center gap-2.5 text-left flex-1 min-h-[28px]"
                >
                  <span
                    className={`h-4.5 w-4.5 rounded-md border flex items-center justify-center shrink-0 ${
                      st.done
                        ? 'bg-[var(--ok)] border-[var(--ok)] text-white'
                        : 'border-[var(--border-strong)]'
                    }`}
                  >
                    {st.done && <Check className="w-3 h-3 stroke-[2.5]" />}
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
                  className="p-1 text-[var(--text-tertiary)] hover:text-[var(--terra)]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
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
              className="h-11 w-11 rounded-xl border border-[var(--border)] bg-[var(--bg)] flex items-center justify-center text-[var(--text-secondary)] active:bg-[var(--bg-subtle)]"
            >
              <Plus className="w-4 h-4" />
            </button>
          </form>
        </div>

        {/* Notes */}
        <div>
          <div className="text-[12px] font-medium uppercase tracking-wider text-[var(--text-secondary)] mb-1.5">
            Заметка
          </div>
          <textarea
            rows={2}
            placeholder="Комментарий, размеры, ссылки..."
            value={task.notes || ''}
            onChange={(e) => onUpdate(task.id, { notes: e.target.value })}
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)]"
          />
        </div>

        {/* Quick reschedule / delete */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onDefer(task.id, 'tomorrow');
                onClose();
              }}
              className="h-10 px-3 rounded-xl bg-[var(--bg-subtle)] text-[13px] font-medium text-[var(--text)] flex items-center gap-1.5 active:scale-97"
            >
              <ArrowRight className="w-3.5 h-3.5" />
              На завтра
            </button>
            <button
              type="button"
              onClick={() => {
                onDefer(task.id, 'inbox');
                onClose();
              }}
              className="h-10 px-3 rounded-xl bg-[var(--bg-subtle)] text-[13px] font-medium text-[var(--text-secondary)] flex items-center gap-1.5 active:scale-97"
            >
              <Inbox className="w-3.5 h-3.5" />
              Во входящие
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              onDelete(task.id);
              onClose();
            }}
            className="h-10 px-3 rounded-xl text-[13px] font-medium text-[var(--terra)] flex items-center gap-1.5 active:bg-[var(--terra-soft)]"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Удалить
          </button>
        </div>
      </div>
    </BottomSheet>
  );
};
