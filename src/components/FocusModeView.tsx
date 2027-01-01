import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Pause, Play, Plus, X } from 'lucide-react';
import { LessonBlock, ScheduledTask, TaskTag } from '../types';
import { timeToMinutes, todayISO } from '../lib/dates';
import { FocusTimerController } from '../hooks/useFocusTimer';

interface FocusModeViewProps {
  open: boolean;
  focusTimer: FocusTimerController;
  calendarEvents: LessonBlock[];
  tasks: ScheduledTask[];
  today?: string;
  nowMins?: number;
  onClose: () => void;
  onCompleteTask: (taskId: string) => void;
  onQuickInboxNote: (text: string, autoPlace: boolean, tag: TaskTag) => void;
}

export const FocusModeView: React.FC<FocusModeViewProps> = ({
  open,
  focusTimer,
  calendarEvents,
  tasks,
  today: todayProp,
  nowMins: nowMinsProp,
  onClose,
  onCompleteTask,
  onQuickInboxNote,
}) => {
  const [confirmEarly, setConfirmEarly] = useState(false);
  const [thought, setThought] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmEarly(false);
      return;
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (confirmEarly) setConfirmEarly(false);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, confirmEarly, onClose]);

  const nextEvent = useMemo(() => {
    const today = todayProp || todayISO();
    const d = new Date();
    const nowM = nowMinsProp ?? (d.getHours() * 60 + d.getMinutes());
    const candidates: Array<{ title: string; startTime: string; startM: number }> = [];
    for (const ev of calendarEvents) {
      if (ev.date !== today) continue;
      const sm = timeToMinutes(ev.startTime);
      if (sm !== null && sm > nowM) candidates.push({ title: ev.title, startTime: ev.startTime, startM: sm });
    }
    for (const t of tasks) {
      if (t.date !== today || t.done || t.id === focusTimer.activeTaskId || !t.startTime) continue;
      const sm = timeToMinutes(t.startTime);
      if (sm !== null && sm > nowM) candidates.push({ title: t.title, startTime: t.startTime, startM: sm });
    }
    candidates.sort((a, b) => a.startM - b.startM);
    return candidates[0] || null;
  }, [calendarEvents, tasks, focusTimer.activeTaskId, todayProp, nowMinsProp]);

  if (!open) return null;

  const activeTask = tasks.find((t) => t.id === focusTimer.activeTaskId) || null;
  const totalSec = Math.max(1, focusTimer.presetMins * 60);
  const progress = Math.max(0, Math.min(1, 1 - focusTimer.remainingSec / totalSec));
  const circumference = 2 * Math.PI * 102;
  const dashOffset = circumference * (1 - progress);
  const mm = String(Math.floor(focusTimer.remainingSec / 60)).padStart(2, '0');
  const ss = String(focusTimer.remainingSec % 60).padStart(2, '0');

  const handleSaveThought = (e: React.FormEvent) => {
    e.preventDefault();
    const txt = thought.trim();
    if (!txt) return;
    onQuickInboxNote(txt, false, activeTask?.tag || 'Учёба');
    setThought('');
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 1800);
  };

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-label="Режим фокуса"
      className="fixed inset-0 z-50 bg-[var(--bg)] text-[var(--text)] flex flex-col justify-between px-6 py-5 safe-top safe-sheet-bottom animate-fade-in"
    >
      {/* Header */}
      <div className="max-w-md w-full mx-auto flex items-center justify-between gap-2">
        <span className="text-[14px] font-medium text-[var(--text-secondary)]">
          {activeTask?.endTime ? `Фокус · до ${activeTask.endTime}` : 'Режим фокуса'}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Свернуть фокус"
          className="min-h-[44px] min-w-[44px] -mr-2 rounded-full bg-[var(--bg-subtle)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text)] transition-colors"
        >
          <X className="w-4 h-4" strokeWidth={1.75} />
        </button>
      </div>

      {/* Center ring & task title — NOT inside aria-live to avoid per-second announcements */}
      <div className="max-w-md w-full mx-auto flex flex-col items-center text-center gap-6 my-auto">
        <h2 className="text-[24px] leading-8 font-semibold tracking-tight text-[var(--text)]">
          {focusTimer.activeTaskTitle || activeTask?.title || 'Сфокусированная работа'}
        </h2>

        <div className="relative w-[228px] h-[228px] flex items-center justify-center">
          <svg
            width="228"
            height="228"
            viewBox="0 0 228 228"
            className="absolute inset-0 -rotate-90"
            aria-hidden="true"
          >
            <circle
              cx="114"
              cy="114"
              r="102"
              stroke="var(--bg-muted)"
              strokeWidth="6"
              fill="none"
            />
            <circle
              cx="114"
              cy="114"
              r="102"
              stroke="var(--accent)"
              strokeWidth="6"
              fill="none"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
            />
          </svg>
          <div>
            <div className="font-mono-num text-[48px] leading-none font-semibold tracking-tight text-[var(--text)]">
              {mm}:{ss}
            </div>
            <div className="text-[14px] text-[var(--text-secondary)] mt-2 tabular-nums">
              из {focusTimer.presetMins} мин
            </div>
          </div>
        </div>

        {/* Presets (10 / 25 / 45 — never resets a running or paused session) */}
        <div className="inline-flex rounded-[10px] bg-[var(--bg-subtle)] p-[3px] gap-0.5">
          {([10, 25, 45] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={focusTimer.presetMins === m}
              onClick={() => focusTimer.selectPreset(m)}
              className={`min-h-[36px] px-3.5 rounded-[8px] text-[13.5px] font-medium tabular-nums transition-colors ${
                focusTimer.presetMins === m
                  ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              {m} мин
            </button>
          ))}
        </div>

        {nextEvent && (
          <div className="text-[14px] text-[var(--text-secondary)] tabular-nums">
            Далее в {nextEvent.startTime} · {nextEvent.title}
          </div>
        )}
      </div>

      {/* Controls & quick thought capture */}
      <div className="max-w-md w-full mx-auto space-y-3">
        {confirmEarly ? (
          <div className="rounded-[16px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] p-4 space-y-3 shadow-card">
            <div className="text-[15px] font-semibold text-[var(--text)]">
              Завершить сессию раньше?
            </div>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  focusTimer.finishEarly();
                  setConfirmEarly(false);
                  onClose();
                }}
                className="w-full min-h-[44px] rounded-[10px] bg-[var(--bg-subtle)] text-[var(--text)] text-[14.5px] font-medium"
              >
                Только завершить сессию
              </button>
              {activeTask && !activeTask.done && (
                <button
                  type="button"
                  onClick={() => {
                    focusTimer.finishEarly();
                    onCompleteTask(activeTask.id);
                    setConfirmEarly(false);
                    onClose();
                  }}
                  className="w-full min-h-[44px] rounded-[10px] bg-[var(--ok)] text-white text-[14.5px] font-medium"
                >
                  Завершить и выполнить задачу
                </button>
              )}
              <button
                type="button"
                onClick={() => setConfirmEarly(false)}
                className="w-full min-h-[40px] rounded-[10px] text-[14px] font-medium text-[var(--text-secondary)]"
              >
                Продолжить
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={focusTimer.toggleCurrent}
              className="min-h-[46px] rounded-[12px] bg-[var(--bg-subtle)] text-[var(--text)] text-[15px] font-medium inline-flex items-center justify-center gap-2"
            >
              {focusTimer.running ? (
                <Pause className="w-4 h-4" strokeWidth={1.75} />
              ) : (
                <Play className="w-4 h-4" strokeWidth={1.75} />
              )}
              <span>{focusTimer.running ? 'Пауза' : 'Продолжить'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (focusTimer.remainingSec > 0) setConfirmEarly(true);
                else {
                  focusTimer.clearSession();
                  onClose();
                }
              }}
              className="min-h-[46px] rounded-[12px] bg-[var(--accent)] text-[var(--accent-ink)] text-[15px] font-medium inline-flex items-center justify-center gap-2"
            >
              <Check className="w-4 h-4" strokeWidth={2} />
              <span>Завершить</span>
            </button>
          </div>
        )}

        <form onSubmit={handleSaveThought} className="flex items-center gap-2 rounded-[12px] bg-[var(--bg-elevated)] border border-[var(--border)] px-3 min-h-[44px]">
          <Plus className="w-4 h-4 text-[var(--text-tertiary)] shrink-0" strokeWidth={1.75} />
          <input
            type="text"
            aria-label="Записать мысль во входящие"
            placeholder="Записать мысль…"
            value={thought}
            onChange={(e) => setThought(e.target.value)}
            className="flex-1 min-w-0 bg-transparent text-[16px] text-[var(--text)] placeholder:text-[var(--text-tertiary)] focus:outline-none py-2"
          />
          {thought.trim() && (
            <button
              type="submit"
              className="min-h-[34px] px-3 rounded-[8px] bg-[var(--accent-soft)] text-[var(--accent)] text-[13px] font-medium shrink-0"
            >
              Во входящие
            </button>
          )}
          {savedNotice && !thought.trim() && (
            <span className="text-[12.5px] text-[var(--ok)] shrink-0">Сохранено</span>
          )}
        </form>
      </div>
    </div>
  );
};
