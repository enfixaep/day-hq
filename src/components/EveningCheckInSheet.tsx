import React from 'react';
import { ArrowRight, Check, Star } from 'lucide-react';
import { HabitConfig, ScheduledTask } from '../types';
import { formatDurationRu, todayISO } from '../lib/dates';
import { BottomSheet } from './BottomSheet';

interface EveningCheckInSheetProps {
  open: boolean;
  onClose: () => void;
  tasks: ScheduledTask[];
  habits: HabitConfig[];
  habitLogs: Record<string, string[]>;
  onToggleTask: (taskId: string) => void;
  onToggleHabit: (habitId: string) => void;
  onDeferAllToTomorrow: () => void;
}

export const EveningCheckInSheet: React.FC<EveningCheckInSheetProps> = ({
  open,
  onClose,
  tasks,
  habits,
  habitLogs,
  onToggleTask,
  onToggleHabit,
  onDeferAllToTomorrow,
}) => {
  const today = todayISO();
  const todayTasks = tasks.filter((t) => t.date === today);
  const doneCount = todayTasks.filter((t) => t.done).length;
  const openTasks = todayTasks.filter((t) => !t.done);
  const todayFocusMins = todayTasks.reduce((acc, t) => acc + (t.focusMinutes || 0), 0);
  const pct = todayTasks.length > 0 ? Math.round((doneCount / todayTasks.length) * 100) : 100;

  const todayHabitIds = habitLogs[today] || [];
  const visibleHabits = habits.filter((h) => !h.hidden).sort((a, b) => a.order - b.order);
  const openHabits = visibleHabits.filter((h) => !todayHabitIds.includes(h.id));

  return (
    <BottomSheet open={open} onClose={onClose} title="Итог дня">
      <div className="space-y-5">
        {/* Completion summary */}
        <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4">
          <div className="flex items-baseline justify-between gap-2 mb-2">
            <span className="text-[14px] font-medium text-[var(--text)]">Выполнено слотов</span>
            <span className="font-mono-num text-[14px] font-medium text-[var(--accent)]">
              {doneCount}/{todayTasks.length}
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
            <div
              style={{ width: `${pct}%` }}
              className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
            />
          </div>
          {todayFocusMins > 0 && (
            <div className="mt-2 font-mono-num text-[12px] text-[var(--text-secondary)]">
              Фокус сегодня: {formatDurationRu(todayFocusMins)}
            </div>
          )}
        </div>

        {/* Remaining habits */}
        <div>
          <div className="text-[13px] font-medium text-[var(--text-secondary)] mb-2">
            {openHabits.length > 0 ? `Осталось по привычкам (${openHabits.length})` : 'Все привычки на сегодня отмечены'}
          </div>
          {openHabits.length > 0 && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] divide-y divide-[var(--border)]">
              {openHabits.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => onToggleHabit(h.id)}
                  className="w-full min-h-[48px] px-4 py-2 flex items-center gap-3 text-left hover:bg-[var(--bg-subtle)]/50 active:bg-[var(--bg-subtle)] transition-colors first:rounded-t-xl last:rounded-b-xl"
                >
                  <span className="h-5 w-5 rounded-full border border-[var(--border-strong)] shrink-0" />
                  <span className="text-[14px] font-medium text-[var(--text)] truncate">{h.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Remaining open tasks */}
        <div>
          <div className="text-[13px] font-medium text-[var(--text-secondary)] mb-2">
            {openTasks.length > 0 ? `Незакрытые слоты (${openTasks.length})` : 'На сегодня хвостов не осталось'}
          </div>
          {openTasks.length > 0 && (
            <div className="space-y-2">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] divide-y divide-[var(--border)]">
                {openTasks.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onToggleTask(t.id)}
                    className="w-full min-h-[48px] px-4 py-2 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-subtle)]/50 transition-colors first:rounded-t-xl last:rounded-b-xl"
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <span className="h-5 w-5 rounded-full border border-[var(--border-strong)] flex items-center justify-center shrink-0">
                        {t.done && <Check className="w-3 h-3" strokeWidth={2.5} />}
                      </span>
                      {t.starred && (
                        <Star
                          className="w-3.5 h-3.5 text-[var(--warn)] fill-current shrink-0"
                          strokeWidth={1.75}
                        />
                      )}
                      <span className="text-[14px] text-[var(--text)] truncate">{t.title}</span>
                    </span>
                    {t.startTime && (
                      <span className="font-mono-num text-[12px] text-[var(--text-tertiary)] shrink-0">
                        {t.startTime}
                      </span>
                    )}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => {
                  onDeferAllToTomorrow();
                  onClose();
                }}
                className="w-full h-11 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] text-[14px] font-medium flex items-center justify-center gap-2 active:scale-98 transition-transform"
              >
                <ArrowRight className="w-4 h-4" strokeWidth={1.75} />
                Перенести оставшиеся на завтра ({openTasks.length})
              </button>
            </div>
          )}
        </div>
      </div>
    </BottomSheet>
  );
};
