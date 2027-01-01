import React, { useMemo } from 'react';
import { Check, Clock, Pause, Play } from 'lucide-react';
import { LessonBlock, ScheduledTask } from '../types';
import { FreeWindow, timeToMinutes } from '../lib/dates';
import { FocusTimerController } from '../hooks/useFocusTimer';

interface NowBannerProps {
  selectedDate: string;
  isToday: boolean;
  nowMins: number;
  calendarEvents: LessonBlock[];
  tasks: ScheduledTask[];
  freeWindows: FreeWindow[];
  focusTimer: FocusTimerController;
  onToggleTask: (taskId: string) => void;
  onOpenFocusMode: () => void;
  onSelectTask?: (taskId: string) => void;
  onSelectEvent?: (event: LessonBlock) => void;
  onAddInWindow?: (window: FreeWindow) => void;
}

interface ActiveSlot {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  startMins: number;
  endMins: number;
  kind: 'event' | 'task';
  tag?: string;
  event?: LessonBlock;
  task?: ScheduledTask;
}

function formatRemainingRu(mins: number): string {
  const m = Math.max(1, Math.round(mins));
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `${h} ч` : `${h} ч ${rem} мин`;
}

export const NowBanner: React.FC<NowBannerProps> = ({
  selectedDate,
  isToday,
  nowMins,
  calendarEvents,
  tasks,
  freeWindows,
  focusTimer,
  onToggleTask,
  onOpenFocusMode,
  onSelectTask,
  onSelectEvent,
  onAddInWindow,
}) => {
  const { active, next } = useMemo(() => {
    const entries: ActiveSlot[] = [];
    for (const ev of calendarEvents) {
      if (ev.date !== selectedDate) continue;
      const s = timeToMinutes(ev.startTime);
      const e = timeToMinutes(ev.endTime);
      if (s === null || e === null) continue;
      const effEnd = e < s ? 1440 : e;
      if (effEnd > s) {
        entries.push({
          id: ev.id,
          title: ev.title,
          startTime: ev.startTime,
          endTime: ev.endTime,
          startMins: s,
          endMins: effEnd,
          kind: 'event',
          event: ev,
        });
      }
    }
    for (const t of tasks) {
      if (t.date !== selectedDate || t.done || !t.startTime) continue;
      const s = timeToMinutes(t.startTime);
      const e = timeToMinutes(t.endTime) ?? (s !== null ? s + 60 : null);
      if (s === null || e === null) continue;
      const effEnd = e < s ? 1440 : e;
      if (effEnd > s) {
        entries.push({
          id: t.id,
          title: t.title,
          startTime: t.startTime,
          endTime: t.endTime || '',
          startMins: s,
          endMins: effEnd,
          kind: 'task',
          tag: t.tag,
          task: t,
        });
      }
    }
    entries.sort((a, b) => a.startMins - b.startMins);

    if (!isToday) {
      return { active: null, next: entries[0] || null };
    }
    const act = entries.find((e) => nowMins >= e.startMins && nowMins < e.endMins) || null;
    const nxt = entries.find((e) => e.startMins > nowMins && e.id !== act?.id) || null;
    return { active: act, next: nxt };
  }, [calendarEvents, tasks, selectedDate, isToday, nowMins]);

  const showFocus = Boolean(focusTimer.hasActiveSession && focusTimer.activeTaskId);
  const mm = String(Math.floor(focusTimer.remainingSec / 60)).padStart(2, '0');
  const ss = String(focusTimer.remainingSec % 60).padStart(2, '0');

  // 1. Active focus session takes hero slot while preserving next event visibility
  if (showFocus) {
    const focusTask = tasks.find((t) => t.id === focusTimer.activeTaskId) || null;
    const totalSec = Math.max(1, focusTimer.presetMins * 60);
    const pct = Math.min(100, Math.round(((totalSec - focusTimer.remainingSec) / totalSec) * 100));
    return (
      <section className="rounded-[18px] bg-[var(--bg-elevated)] shadow-card border border-[var(--border)] p-5 sm:p-6 space-y-3.5">
        <div className="flex items-center justify-between gap-2 text-[13.5px] font-medium text-[var(--accent)]">
          <span>{focusTimer.running ? 'Фокус идёт' : 'Фокус на паузе'}</span>
          <span className="font-mono-num text-[15px] font-semibold">
            {mm}:{ss}
          </span>
        </div>

        <div>
          <button
            type="button"
            onClick={() => focusTimer.activeTaskId && onSelectTask?.(focusTimer.activeTaskId)}
            className="text-left text-[22px] sm:text-[24px] leading-7 font-semibold tracking-tight text-[var(--text)] hover:opacity-80 transition-opacity"
          >
            {focusTimer.activeTaskTitle || focusTask?.title || 'Текущая задача'}
          </button>
          {next && (
            <div className="text-[14px] text-[var(--text-secondary)] mt-1 tabular-nums">
              Далее в {next.startTime}: {next.title}
            </div>
          )}
        </div>

        <div className="h-[5px] w-full rounded-full bg-[var(--bg-muted)] overflow-hidden">
          <div
            style={{ width: `${pct}%` }}
            className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={focusTimer.toggleCurrent}
            className="min-h-[44px] sm:min-h-[40px] flex-1 sm:flex-none px-4 rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] text-[14.5px] font-medium inline-flex items-center justify-center gap-1.5"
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
            onClick={onOpenFocusMode}
            className="min-h-[44px] sm:min-h-[40px] flex-1 sm:flex-none px-4 rounded-[10px] bg-[var(--bg-subtle)] text-[var(--text)] text-[14.5px] font-medium inline-flex items-center justify-center"
          >
            Открыть фокус
          </button>
        </div>
      </section>
    );
  }

  // 2. Current active task or event (only on today)
  if (isToday && active) {
    const total = Math.max(1, active.endMins - active.startMins);
    const elapsed = Math.max(0, nowMins - active.startMins);
    const pct = Math.min(100, Math.round((elapsed / total) * 100));
    const remMins = active.endMins - nowMins;
    const isTask = active.kind === 'task' && active.task;
    const isReadOnlyEvent = active.kind === 'event' && active.event?.source !== 'manual';

    return (
      <section className="rounded-[18px] bg-[var(--bg-elevated)] shadow-card border border-[var(--border)] p-4 sm:p-6 space-y-3">
        <div className="flex items-center justify-between gap-2 text-[13.5px] font-medium text-[var(--accent)]">
          <span className="tabular-nums">
            Сейчас{active.endTime ? ` · до ${active.endTime}` : ''}
          </span>
          <span className="tabular-nums">{formatRemainingRu(remMins)}</span>
        </div>

        <div>
          <button
            type="button"
            onClick={() => {
              if (active.task) onSelectTask?.(active.task.id);
              else if (active.event) onSelectEvent?.(active.event);
            }}
            className="text-left text-[21px] sm:text-[24px] leading-7 font-semibold tracking-tight text-[var(--text)] hover:opacity-80 transition-opacity"
          >
            {active.title}
          </button>
          <div className="text-[13.5px] text-[var(--text-secondary)] mt-1 tabular-nums flex flex-wrap items-center gap-x-2">
            <span>
              {active.startTime} — {active.endTime}
            </span>
            {active.tag && <span>· {active.tag}</span>}
            {active.event?.location && <span>· {active.event.location}</span>}
            {isReadOnlyEvent && <span>· только чтение</span>}
            {next && (
              <span className="hidden sm:inline">
                · Далее в {next.startTime}: {next.title}
              </span>
            )}
          </div>
        </div>

        <div className="h-[5px] w-full rounded-full bg-[var(--bg-muted)] overflow-hidden">
          <div
            style={{ width: `${pct}%` }}
            className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
          />
        </div>

        {isTask && (
          <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => {
                focusTimer.toggleForTask(active.id, active.title);
                onOpenFocusMode();
              }}
              className="min-h-[44px] sm:min-h-[40px] px-3 sm:px-4 rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] text-[14.5px] font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap active:scale-[0.98] transition-transform"
            >
              <Play className="w-4 h-4 shrink-0" strokeWidth={1.75} />
              <span>Начать фокус</span>
            </button>
            <button
              type="button"
              onClick={() => onToggleTask(active.id)}
              className="min-h-[44px] sm:min-h-[40px] px-3 sm:px-4 rounded-[10px] bg-[var(--bg-subtle)] text-[var(--text)] text-[14.5px] font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap active:scale-[0.98] transition-transform"
            >
              <Check className="w-4 h-4 shrink-0" strokeWidth={2} />
              <span>Готово</span>
            </button>
          </div>
        )}
      </section>
    );
  }

  // 3. No active slot — show upcoming event or nearest free window
  if (isToday && next) {
    const untilMins = Math.max(1, next.startMins - nowMins);
    return (
      <section className="rounded-[18px] bg-[var(--bg-elevated)] shadow-card border border-[var(--border)] p-4 sm:p-5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13.5px] font-medium text-[var(--text-secondary)] flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.75} />
            <span className="tabular-nums">Свободно · через {formatRemainingRu(untilMins)}</span>
          </div>
          <div className="text-[19px] sm:text-[21px] leading-6 font-semibold text-[var(--text)] truncate mt-1">
            {next.title}
          </div>
          <div className="text-[13.5px] tabular-nums text-[var(--text-secondary)] mt-0.5">
            {next.startTime} — {next.endTime}
          </div>
        </div>
        {freeWindows[0] && onAddInWindow && (
          <button
            type="button"
            onClick={() => onAddInWindow(freeWindows[0])}
            className="min-h-[44px] sm:min-h-[40px] px-3.5 rounded-[10px] bg-[var(--accent-soft)] text-[var(--accent)] text-[14px] font-medium shrink-0"
          >
            Добавить
          </button>
        )}
      </section>
    );
  }

  if (freeWindows[0] && isToday) {
    return (
      <section className="rounded-[18px] bg-[var(--bg-elevated)] shadow-card border border-[var(--border)] p-4 sm:p-5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13.5px] font-medium text-[var(--text-secondary)]">
            Сейчас свободно
          </div>
          <div className="text-[18px] font-semibold text-[var(--text)] tabular-nums mt-0.5">
            {freeWindows[0].startTime} — {freeWindows[0].endTime}
          </div>
        </div>
        {onAddInWindow && (
          <button
            type="button"
            onClick={() => onAddInWindow(freeWindows[0])}
            className="min-h-[44px] sm:min-h-[40px] px-3.5 rounded-[10px] bg-[var(--accent-soft)] text-[var(--accent)] text-[14px] font-medium shrink-0"
          >
            Добавить
          </button>
        )}
      </section>
    );
  }

  return null;
};
