import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Star } from 'lucide-react';
import { HabitConfig, LessonBlock, ScheduledTask } from '../types';
import { addDaysISO, formatDurationRu, todayISO } from '../lib/dates';
import { computeDurationMinutes, computeRemainingFreeSummary, formatTasksCountRu } from '../lib/viewHelpers';
import { BottomSheet } from './BottomSheet';

export interface DeferBatchResult {
  movedIds: string[];
  failedIds: string[];
  skippedIds: string[];
}

interface EveningCheckInSheetProps {
  open: boolean;
  onClose: () => void;
  tasks: ScheduledTask[];
  calendarEvents?: LessonBlock[];
  habits: HabitConfig[];
  habitLogs: Record<string, string[]>;
  onToggleTask: (taskId: string) => void;
  onToggleHabit: (habitId: string) => void;
  onDeferSelectedToTomorrow: (taskIds: string[]) => DeferBatchResult;
  onOpenTomorrowPlan?: (tomorrowIso: string) => void;
}

export const EveningCheckInSheet: React.FC<EveningCheckInSheetProps> = ({
  open,
  onClose,
  tasks,
  calendarEvents = [],
  habits,
  habitLogs,
  onToggleTask,
  onToggleHabit,
  onDeferSelectedToTomorrow,
  onOpenTomorrowPlan,
}) => {
  const today = todayISO();
  const tomorrow = addDaysISO(today, 1);
  const todayTasks = useMemo(() => tasks.filter((t) => t.date === today), [tasks, today]);
  const doneCount = todayTasks.filter((t) => t.done).length;
  const openTasks = useMemo(() => todayTasks.filter((t) => !t.done), [todayTasks]);
  const todayFocusMins = todayTasks.reduce((acc, t) => acc + (t.focusMinutes || 0), 0);
  const pct = todayTasks.length > 0 ? Math.round((doneCount / todayTasks.length) * 100) : 100;

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [lastResult, setLastResult] = useState<DeferBatchResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setSelectedIds(openTasks.map((t) => t.id));
    setLastResult(null);
    // Reset selection when modal opens freshly (not on every background tick)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Prune any tasks that were completed or deleted in another tab while open
  const validSelectedIds = useMemo(() => {
    const openSet = new Set(openTasks.map((t) => t.id));
    return selectedIds.filter((id) => openSet.has(id));
  }, [selectedIds, openTasks]);

  const todayHabitIds = habitLogs[today] || [];
  const visibleHabits = habits.filter((h) => !h.hidden).sort((a, b) => a.order - b.order);
  const doneHabitsCount = visibleHabits.filter((h) => todayHabitIds.includes(h.id)).length;
  const openHabits = visibleHabits.filter((h) => !todayHabitIds.includes(h.id));

  // Preview tomorrow's workload including selected tasks
  const tomorrowPreview = useMemo(() => {
    const tmEvents = calendarEvents.filter((e) => e.date === tomorrow);
    const tmTasks = tasks.filter((t) => t.date === tomorrow && !t.done);
    const baseFree = computeRemainingFreeSummary(tomorrow, tmEvents, tmTasks, new Date(`${tomorrow}T08:00:00`), 30);
    const selectedMins = openTasks
      .filter((t) => validSelectedIds.includes(t.id))
      .reduce((acc, t) => acc + (computeDurationMinutes(t.startTime, t.endTime) ?? 60), 0);
    const existingTmMins = tmTasks.reduce(
      (acc, t) => acc + (computeDurationMinutes(t.startTime, t.endTime) ?? 60),
      0
    );
    const projectedFree = Math.max(0, baseFree.totalFreeMins - selectedMins);
    return { existingTmCount: tmTasks.length, existingTmMins, selectedMins, projectedFree };
  }, [calendarEvents, tasks, tomorrow, openTasks, validSelectedIds]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleTransfer = (ids: string[]) => {
    if (ids.length === 0) return;
    const res = onDeferSelectedToTomorrow(ids);
    setLastResult(res);
    // Keep only failed IDs selected for safe retry (never re-move succeeded ones)
    setSelectedIds(res.failedIds);
    if (res.failedIds.length === 0 && res.movedIds.length > 0) {
      // Keep sheet open with confirmation + "Открыть завтра" action
    }
  };

  return (
    <BottomSheet open={open} onClose={onClose} title="Итог дня" allowExpand>
      <div className="space-y-5">
        {/* Completion summary */}
        <div className="rounded-[14px] bg-[var(--bg)] border border-[var(--border)] p-4 space-y-2.5">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[15px] font-medium text-[var(--text)]">Выполнено задач</span>
            <span className="text-[15px] font-semibold tabular-nums text-[var(--ok)]">
              {doneCount} из {todayTasks.length}
            </span>
          </div>
          <div className="h-[5px] w-full rounded-full bg-[var(--bg-muted)] overflow-hidden">
            <div
              style={{ width: `${pct}%` }}
              className="h-full rounded-full bg-[var(--ok)] transition-[width] duration-300"
            />
          </div>
          <div className="text-[13.5px] tabular-nums text-[var(--text-secondary)]">
            {todayFocusMins > 0 ? `Фокус сегодня: ${formatDurationRu(todayFocusMins)} · ` : ''}
            Привычки: {doneHabitsCount} из {visibleHabits.length}
          </div>
        </div>

        {/* Remaining habits */}
        {openHabits.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[14px] font-medium text-[var(--text-secondary)]">
              Привычки на сегодня ({openHabits.length})
            </div>
            <div className="divide-y divide-[var(--border)]">
              {openHabits.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => onToggleHabit(h.id)}
                  className="w-full min-h-[46px] flex items-center gap-3 text-left hover:bg-[var(--bg-subtle)]/60 rounded-[8px] px-1 -mx-1 transition-colors"
                >
                  <span className="w-[22px] h-[22px] rounded-full border-[1.5px] border-[var(--ctrl-border)] shrink-0" />
                  <span className="text-[15px] font-medium text-[var(--text)] truncate">{h.title}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Partial transfer result feedback */}
        {lastResult && (
          <div
            role="status"
            className={`rounded-[12px] p-3 text-[13.5px] space-y-1.5 ${
              lastResult.failedIds.length > 0
                ? 'bg-[var(--warn-soft)] text-[var(--text)]'
                : 'bg-[var(--ok-soft)] text-[var(--ok)]'
            }`}
          >
            <div>
              Перенесено на завтра: <strong>{lastResult.movedIds.length}</strong>
              {lastResult.skippedIds.length > 0 ? ` · пропущено: ${lastResult.skippedIds.length}` : ''}
              {lastResult.failedIds.length > 0 ? ` · не поместилось: ${lastResult.failedIds.length}` : ''}
            </div>
            {lastResult.failedIds.length > 0 && (
              <button
                type="button"
                onClick={() => handleTransfer(lastResult.failedIds)}
                className="min-h-[36px] px-3 rounded-[8px] bg-[var(--bg-elevated)] text-[var(--text)] font-medium text-[13px]"
              >
                Повторить для неперенесённых ({lastResult.failedIds.length})
              </button>
            )}
          </div>
        )}

        {/* Unfinished tasks with checkboxes for selective deferral */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[14px] font-medium text-[var(--text-secondary)]">
              {openTasks.length > 0
                ? `Незавершённые задачи (${openTasks.length})`
                : 'На сегодня все задачи завершены'}
            </span>
            {openTasks.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  setSelectedIds(
                    validSelectedIds.length === openTasks.length
                      ? []
                      : openTasks.map((t) => t.id)
                  )
                }
                className="text-[13px] font-medium text-[var(--accent)]"
              >
                {validSelectedIds.length === openTasks.length ? 'Снять все' : 'Выбрать все'}
              </button>
            )}
          </div>

          {openTasks.length > 0 && (
            <>
              <div className="divide-y divide-[var(--border)]">
                {openTasks.map((t) => {
                  const checked = validSelectedIds.includes(t.id);
                  return (
                    <div key={t.id} className="flex items-center gap-2 min-h-[48px]">
                      <input
                        type="checkbox"
                        aria-label={`Выбрать для переноса: ${t.title}`}
                        checked={checked}
                        onChange={() => toggleSelect(t.id)}
                        className="w-5 h-5 accent-[var(--accent)] shrink-0"
                      />
                      <button
                        type="button"
                        onClick={() => onToggleTask(t.id)}
                        title="Отметить выполненной"
                        className="flex-1 min-w-0 flex items-center gap-2 text-left py-2"
                      >
                        {t.starred && (
                          <Star
                            className="w-3.5 h-3.5 text-[var(--warn)] fill-current shrink-0"
                            strokeWidth={1.75}
                          />
                        )}
                        <span className="text-[15px] text-[var(--text)] truncate">{t.title}</span>
                      </button>
                      {t.startTime && (
                        <span className="text-[13px] tabular-nums text-[var(--text-secondary)] shrink-0">
                          {t.startTime}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Tomorrow load preview */}
              <div className="rounded-[12px] bg-[var(--bg)] border border-[var(--border)] px-3.5 py-2.5 text-[13px] text-[var(--text-secondary)] tabular-nums">
                Завтра сейчас: {formatTasksCountRu(tomorrowPreview.existingTmCount)} (
                {formatDurationRu(tomorrowPreview.existingTmMins)}). С учётом выбора добавится{' '}
                {formatDurationRu(tomorrowPreview.selectedMins)}, останется ~
                {formatDurationRu(tomorrowPreview.projectedFree)} свободно.
              </div>

              <button
                type="button"
                disabled={validSelectedIds.length === 0}
                onClick={() => handleTransfer(validSelectedIds)}
                className="w-full min-h-[44px] rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] text-[14.5px] font-medium inline-flex items-center justify-center gap-2 disabled:opacity-40"
              >
                <ArrowRight className="w-4 h-4" strokeWidth={1.75} />
                <span>
                  {validSelectedIds.length === 0
                    ? 'Выберите задачи для переноса'
                    : `Перенести на завтра (${validSelectedIds.length})`}
                </span>
              </button>
            </>
          )}

          {onOpenTomorrowPlan && (
            <button
              type="button"
              onClick={() => {
                onOpenTomorrowPlan(tomorrow);
                onClose();
              }}
              className="w-full min-h-[44px] rounded-[10px] bg-[var(--bg-subtle)] text-[var(--text)] text-[14.5px] font-medium inline-flex items-center justify-center gap-1.5"
            >
              <span>Открыть план на завтра</span>
            </button>
          )}
        </div>
      </div>
    </BottomSheet>
  );
};
