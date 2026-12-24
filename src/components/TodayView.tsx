import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  Lock,
  Plus,
  SlidersHorizontal,
} from 'lucide-react';
import { HabitConfig, LessonBlock, ScheduledTask, TaskTag } from '../types';
import { getLastNDays, timeToMinutes, todayISO } from '../lib/dates';

const TAGS: TaskTag[] = ['Учёба', 'Быт', 'Зал', 'Личное'];

const TAG_STYLE: Record<TaskTag, string> = {
  Учёба: 'bg-[var(--accent-soft)] text-[var(--accent)]',
  Быт: 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]',
  Зал: 'bg-[var(--ok-soft)] text-[var(--ok)]',
  Личное: 'bg-[var(--terra-soft)] text-[var(--terra)]',
};

interface TodayViewProps {
  lessons: LessonBlock[];
  tasks: ScheduledTask[];
  habits: HabitConfig[];
  habitLogs: Record<string, string[]>;
  onQuickAdd: (text: string, toToday: boolean, tag: TaskTag) => void;
  onToggleTask: (taskId: string) => void;
  onDeferTask: (taskId: string, target: 'tomorrow' | 'inbox') => void;
  onSelectTask: (task: ScheduledTask) => void;
  onToggleHabit: (habitId: string) => void;
  onOpenHabitSettings: () => void;
}

type TimelineEntry =
  | { kind: 'lesson'; sortMins: number; lesson: LessonBlock }
  | { kind: 'task'; sortMins: number; task: ScheduledTask };

export const TodayView: React.FC<TodayViewProps> = ({
  lessons,
  tasks,
  habits,
  habitLogs,
  onQuickAdd,
  onToggleTask,
  onDeferTask,
  onSelectTask,
  onToggleHabit,
  onOpenHabitSettings,
}) => {
  const today = todayISO();
  const [inputText, setInputText] = useState('');
  const [directToToday, setDirectToToday] = useState(false);
  const [selectedTag, setSelectedTag] = useState<TaskTag>('Учёба');

  const last7Days = useMemo(() => getLastNDays(today, 7), [today]);
  const todayHabitIds = habitLogs[today] || [];

  const visibleHabits = useMemo(
    () => habits.filter((h) => !h.hidden).sort((a, b) => a.order - b.order),
    [habits]
  );

  const timeline = useMemo<TimelineEntry[]>(() => {
    const items: TimelineEntry[] = [];
    for (const l of lessons) {
      if (l.date !== today) continue;
      items.push({
        kind: 'lesson',
        sortMins: timeToMinutes(l.startTime) ?? 540,
        lesson: l,
      });
    }
    for (const t of tasks) {
      if (t.date !== today) continue;
      items.push({
        kind: 'task',
        sortMins: timeToMinutes(t.startTime) ?? 1200,
        task: t,
      });
    }
    items.sort((a, b) => a.sortMins - b.sortMins);
    return items;
  }, [lessons, tasks, today]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim()) return;
    onQuickAdd(inputText, directToToday, selectedTag);
    setInputText('');
  };

  return (
    <div className="space-y-6 pb-8">
      {/* 1. Quick Capture Bar */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] p-3 transition-colors">
        <form onSubmit={handleSubmit}>
          <div className="flex items-center gap-2">
            <input
              type="text"
              placeholder={
                directToToday
                  ? 'Поставить задачу в свободный слот сегодня...'
                  : 'Быстро записать мысль или задачу...'
              }
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              className="flex-1 bg-transparent py-1.5 px-1 text-[var(--text)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
            />
            <button
              type="submit"
              disabled={!inputText.trim()}
              aria-label="Добавить"
              className="h-10 w-10 shrink-0 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] flex items-center justify-center disabled:opacity-30 active:scale-95 transition-all"
            >
              <Plus className="w-4.5 h-4.5" />
            </button>
          </div>

          <div className="mt-2 pt-2 border-t border-[var(--border)] flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setDirectToToday(false)}
                className={`px-2.5 py-1 rounded-lg text-[12px] font-medium transition-colors ${
                  !directToToday
                    ? 'bg-[var(--bg-subtle)] text-[var(--text)]'
                    : 'text-[var(--text-tertiary)]'
                }`}
              >
                Во входящие
              </button>
              <button
                type="button"
                onClick={() => setDirectToToday(true)}
                className={`px-2.5 py-1 rounded-lg text-[12px] font-medium transition-colors ${
                  directToToday
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-tertiary)]'
                }`}
              >
                Сразу на сегодня
              </button>
            </div>

            <div className="flex items-center gap-1">
              {TAGS.map((tg) => (
                <button
                  key={tg}
                  type="button"
                  onClick={() => setSelectedTag(tg)}
                  className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-opacity ${
                    selectedTag === tg
                      ? TAG_STYLE[tg]
                      : 'text-[var(--text-tertiary)] opacity-70 hover:opacity-100'
                  }`}
                >
                  {tg}
                </button>
              ))}
            </div>
          </div>
        </form>
      </section>

      {/* 2. Day Timeline (University classes + Task slots) */}
      <section>
        <div className="flex items-baseline justify-between mb-2.5 px-0.5">
          <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Таймлайн дня
          </h2>
          <span className="text-[12px] tabular-nums text-[var(--text-tertiary)]">
            {tasks.filter((t) => t.date === today && t.done).length}/
            {tasks.filter((t) => t.date === today).length} выполнено
          </span>
        </div>

        {timeline.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border-strong)] px-4 py-7 text-center">
            <p className="text-[14px] text-[var(--text-secondary)]">
              На сегодня слотов пока нет
            </p>
            <p className="text-[12px] text-[var(--text-tertiary)] mt-1">
              Добавьте задачу сверху или перекиньте из вкладки «Входящие»
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {timeline.map((entry) => {
              if (entry.kind === 'lesson') {
                const { lesson } = entry;
                return (
                  <div
                    key={lesson.id}
                    className="rounded-2xl border border-[var(--border)] bg-[var(--bg-subtle)]/75 px-3.5 py-2.5 flex items-center gap-3"
                  >
                    <div className="w-[88px] shrink-0 text-[12px] font-medium tabular-nums text-[var(--text-secondary)]">
                      {lesson.startTime}–{lesson.endTime}
                    </div>
                    <div className="h-7 w-[2px] rounded-full bg-[var(--border-strong)] shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <BookOpen className="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0" />
                        <span className="text-[14px] font-medium text-[var(--text-secondary)] truncate">
                          {lesson.title}
                        </span>
                      </div>
                      {lesson.location && (
                        <div className="text-[12px] text-[var(--text-tertiary)] truncate mt-0.5">
                          {lesson.location}
                        </div>
                      )}
                    </div>
                    <Lock
                      className="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0 opacity-60"
                      aria-label="Пара по расписанию"
                    />
                  </div>
                );
              }

              const { task } = entry;
              const subTotal = task.subtasks.length;
              const subDone = task.subtasks.filter((s) => s.done).length;

              return (
                <div
                  key={task.id}
                  className={`rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-1.5 flex items-center gap-1 transition-opacity ${
                    task.done ? 'opacity-60' : ''
                  }`}
                >
                  {/* 44x44px 1-tap checkbox zone */}
                  <button
                    type="button"
                    onClick={() => onToggleTask(task.id)}
                    aria-label={task.done ? 'Снять отметку' : 'Отметить выполненным'}
                    className="h-11 w-11 shrink-0 flex items-center justify-center rounded-xl active:bg-[var(--bg-subtle)]"
                  >
                    <span
                      className={`h-5.5 w-5.5 rounded-full border flex items-center justify-center transition-all duration-150 ${
                        task.done
                          ? 'bg-[var(--ok)] border-[var(--ok)] text-white scale-95'
                          : 'border-[var(--border-strong)] bg-transparent'
                      }`}
                    >
                      {task.done && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
                    </span>
                  </button>

                  {/* Main tap area opens bottom sheet */}
                  <button
                    type="button"
                    onClick={() => onSelectTask(task)}
                    className="flex-1 min-w-0 text-left py-1.5 pr-1"
                  >
                    <div className="flex items-center gap-2 mb-0.5">
                      {task.startTime && (
                        <span className="text-[12px] font-medium tabular-nums text-[var(--text-secondary)]">
                          {task.startTime}
                          {task.endTime ? `–${task.endTime}` : ''}
                        </span>
                      )}
                      <span
                        className={`px-2 py-0.2 rounded-md text-[11px] font-medium ${
                          TAG_STYLE[task.tag]
                        }`}
                      >
                        {task.tag}
                      </span>
                      {subTotal > 0 && (
                        <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
                          {subDone}/{subTotal}
                        </span>
                      )}
                    </div>
                    <div
                      className={`text-[15px] leading-snug transition-all ${
                        task.done
                          ? 'line-through text-[var(--text-tertiary)]'
                          : 'text-[var(--text)] font-medium'
                      }`}
                    >
                      {task.title}
                    </div>
                  </button>

                  {/* Quick 1-tap defer to tomorrow (only when not done) */}
                  {!task.done ? (
                    <button
                      type="button"
                      onClick={() => onDeferTask(task.id, 'tomorrow')}
                      title="Не успел → перенести на завтра"
                      aria-label="Перенести на завтра"
                      className="h-11 w-10 shrink-0 flex items-center justify-center rounded-xl text-[var(--text-tertiary)] hover:text-[var(--text)] active:bg-[var(--bg-subtle)]"
                    >
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onSelectTask(task)}
                      aria-label="Открыть"
                      className="h-11 w-9 shrink-0 flex items-center justify-center text-[var(--text-tertiary)]"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. Compact Habits Block */}
      <section>
        <div className="flex items-center justify-between mb-2.5 px-0.5">
          <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Привычки и ритм
          </h2>
          <button
            type="button"
            onClick={onOpenHabitSettings}
            className="text-[12px] text-[var(--text-secondary)] flex items-center gap-1 py-1 px-1.5 -mr-1.5 rounded-lg active:bg-[var(--bg-subtle)]"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Изменить</span>
          </button>
        </div>

        <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] divide-y divide-[var(--border)]">
          {visibleHabits.map((habit) => {
            const doneToday = todayHabitIds.includes(habit.id);
            const count7 = last7Days.reduce((acc, d) => {
              const list = habitLogs[d] || [];
              return acc + (list.includes(habit.id) ? 1 : 0);
            }, 0);

            const targetReached =
              habit.frequency === 'weekly'
                ? count7 >= habit.targetPerWeek
                : count7 >= 7;

            const labelRight =
              habit.frequency === 'weekly'
                ? `${count7}/${habit.targetPerWeek} за нед.`
                : `${count7}/7 дн.`;

            return (
              <button
                key={habit.id}
                type="button"
                onClick={() => onToggleHabit(habit.id)}
                className="w-full px-3.5 py-2.5 min-h-[54px] flex items-center justify-between gap-3 text-left active:bg-[var(--bg-subtle)]/70 transition-colors first:rounded-t-2xl last:rounded-b-2xl"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className={`h-6 w-6 rounded-full border flex items-center justify-center shrink-0 transition-all duration-150 ${
                      doneToday
                        ? 'bg-[var(--accent)] border-[var(--accent)] text-white scale-100'
                        : targetReached && habit.frequency === 'weekly'
                        ? 'border-[var(--ok)] bg-[var(--ok-soft)] text-[var(--ok)]'
                        : 'border-[var(--border-strong)] bg-transparent'
                    }`}
                  >
                    {doneToday && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
                  </span>
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-[var(--text)] truncate">
                      {habit.title}
                    </div>
                    {habit.subtitle && (
                      <div className="text-[11.5px] text-[var(--text-tertiary)] truncate">
                        {habit.subtitle}
                      </div>
                    )}
                  </div>
                </div>

                {/* Calm 7-day progress dots + fraction */}
                <div className="flex flex-col items-end shrink-0 gap-1">
                  <span
                    className={`text-[11.5px] font-medium tabular-nums ${
                      targetReached ? 'text-[var(--ok)]' : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {labelRight}
                  </span>
                  <div className="flex items-center gap-1">
                    {last7Days.map((d) => {
                      const hit = (habitLogs[d] || []).includes(habit.id);
                      return (
                        <span
                          key={d}
                          className={`h-1.5 w-2.5 rounded-full transition-colors ${
                            hit
                              ? targetReached
                                ? 'bg-[var(--ok)]'
                                : 'bg-[var(--accent)]'
                              : 'bg-[var(--bg-muted)]'
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
};
