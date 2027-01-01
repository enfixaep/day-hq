import React, { useMemo, useRef, useState } from 'react';
import { Check, SlidersHorizontal } from 'lucide-react';
import { HabitConfig } from '../types';
import { addDaysISO, formatLocalISO, parseLocalISO, todayISO } from '../lib/dates';
import { getWeekDatesStartingMonday } from '../lib/viewHelpers';

const DAY_LETTERS = ['П', 'В', 'С', 'Ч', 'П', 'С', 'В'];

interface HabitsMatrixProps {
  habits: HabitConfig[];
  habitLogs: Record<string, string[]>;
  anchorDate?: string;
  onToggleHabit: (habitId: string, dateIso: string) => void;
  onOpenSettings?: () => void;
}

export const HabitsMatrix: React.FC<HabitsMatrixProps> = ({
  habits,
  habitLogs,
  anchorDate,
  onToggleHabit,
  onOpenSettings,
}) => {
  const today = todayISO();
  const refDate = anchorDate || today;
  const [poppingId, setPoppingId] = useState<string | null>(null);
  const popTimerRef = useRef<number | null>(null);

  const handleToggle = (habitId: string) => {
    setPoppingId(habitId);
    if (popTimerRef.current !== null) window.clearTimeout(popTimerRef.current);
    popTimerRef.current = window.setTimeout(() => setPoppingId(null), 320);
    onToggleHabit(habitId, refDate);
  };
  const weekDates = useMemo(() => getWeekDatesStartingMonday(refDate), [refDate]);
  const visibleHabits = useMemo(
    () => habits.filter((h) => !h.hidden).sort((a, b) => a.order - b.order),
    [habits]
  );

  // Determine earliest known history date so we don't mark unknown historical days as missed
  const earliestLogDate = useMemo(() => {
    const keys = Object.keys(habitLogs).sort();
    return keys[0] || today;
  }, [habitLogs, today]);

  const doneTodayCount = useMemo(() => {
    const log = habitLogs[refDate] || [];
    return visibleHabits.filter((h) => log.includes(h.id)).length;
  }, [habitLogs, refDate, visibleHabits]);

  return (
    <section aria-label="Привычки" className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h2 className="text-[17px] font-semibold tracking-tight text-[var(--text)]">Привычки</h2>
          <span className="text-[13.5px] tabular-nums text-[var(--text-secondary)]">
            {doneTodayCount} из {visibleHabits.length}
          </span>
        </div>
        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Настроить привычки"
            className="min-h-[36px] px-2 -mr-2 rounded-lg text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text)] inline-flex items-center gap-1.5 transition-colors"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>Настроить</span>
          </button>
        )}
      </div>

      {visibleHabits.length === 0 ? (
        <p className="text-[14px] text-[var(--text-secondary)] py-2">
          Привычек пока нет. Добавьте их в настройках.
        </p>
      ) : (
        <div className="space-y-0.5">
          <div
            className="grid items-center gap-[3px] pb-1"
            style={{ gridTemplateColumns: 'minmax(0, 1fr) repeat(7, 16px)' }}
            aria-hidden="true"
          >
            <span />
            {DAY_LETTERS.map((letter, idx) => {
              const d = weekDates[idx];
              const isToday = d === today;
              return (
                <span
                  key={d}
                  className={`text-center text-[12px] font-medium ${
                    isToday ? 'text-[var(--accent)] font-semibold' : 'text-[var(--text-tertiary)]'
                  }`}
                >
                  {letter}
                </span>
              );
            })}
          </div>

          {visibleHabits.map((habit) => {
            const doneOnRef = (habitLogs[refDate] || []).includes(habit.id);
            const weekHitCount = weekDates.reduce(
              (acc, d) => acc + ((habitLogs[d] || []).includes(habit.id) ? 1 : 0),
              0
            );
            return (
              <div
                key={habit.id}
                className="grid items-center gap-[3px] min-h-[44px] rounded-[10px] hover:bg-[var(--bg-subtle)]/70 transition-colors -mx-1 px-1"
                style={{ gridTemplateColumns: 'minmax(0, 1fr) repeat(7, 16px)' }}
              >
                <button
                  type="button"
                  onClick={() => handleToggle(habit.id)}
                  aria-pressed={doneOnRef}
                  aria-label={`${doneOnRef ? 'Снять отметку' : 'Отметить'} «${habit.title}» за ${refDate}`}
                  className="flex items-center gap-2.5 min-w-0 min-h-[44px] text-left pr-1"
                >
                  <span
                    className={`w-[22px] h-[22px] rounded-full border-[1.5px] shrink-0 flex items-center justify-center transition-colors ${
                      doneOnRef
                        ? 'bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-ink)]'
                        : 'border-[var(--ctrl-border)] bg-transparent'
                    } ${poppingId === habit.id ? 'animate-habit-pop' : ''}`}
                  >
                    {doneOnRef && <Check className="w-3.5 h-3.5" strokeWidth={2.5} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14.5px] font-medium text-[var(--text)] truncate">
                      {habit.title}
                    </span>
                    {habit.frequency === 'weekly' && (
                      <span className="block text-[12px] tabular-nums text-[var(--text-secondary)]">
                        {weekHitCount} из {habit.targetPerWeek} в нед.
                      </span>
                    )}
                  </span>
                </button>

                {weekDates.map((d) => {
                  const hit = (habitLogs[d] || []).includes(habit.id);
                  const isFuture = d > today;
                  const beforeHistory = !hit && d < earliestLogDate && d < addDaysISO(today, 0);
                  const dt = parseLocalISO(d);
                  const titleStr = `${habit.title} · ${formatLocalISO(dt)}: ${
                    hit ? 'выполнено' : isFuture ? 'впереди' : beforeHistory ? 'нет данных' : 'не отмечено'
                  }`;
                  return (
                    <span key={d} className="flex items-center justify-center" title={titleStr}>
                      <span
                        className={`w-2 h-2 rounded-full ${
                          hit
                            ? 'bg-[var(--ok)]'
                            : isFuture
                            ? 'border border-[var(--border-strong)] bg-transparent'
                            : beforeHistory
                            ? 'bg-transparent border border-dashed border-[var(--border-strong)]'
                            : 'bg-[var(--bg-muted)]'
                        }`}
                      />
                    </span>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
