import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  CalendarDays,
  Check,
  ChevronRight,
  Lock,
  MapPin,
  Pencil,
  Plus,
  SlidersHorizontal,
} from 'lucide-react';
import { CalendarSource, HabitConfig, LessonBlock, ScheduledTask, TaskTag } from '../types';
import { getLastNDays, timeToMinutes, todayISO } from '../lib/dates';
import { NowBanner } from './NowBanner';

const TAGS: TaskTag[] = ['Учёба', 'Быт', 'Зал', 'Личное'];

const TAG_STYLE: Record<TaskTag, string> = {
  Учёба: 'bg-[var(--accent-soft)] text-[var(--accent)]',
  Быт: 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]',
  Зал: 'bg-[var(--ok-soft)] text-[var(--ok)]',
  Личное: 'bg-[var(--terra-soft)] text-[var(--terra)]',
};

const SOURCE_LABEL: Record<CalendarSource, string> = {
  icloud: 'iCloud',
  gcal: 'Google',
  manual: 'План',
};

interface TodayViewProps {
  calendarEvents: LessonBlock[];
  tasks: ScheduledTask[];
  habits: HabitConfig[];
  habitLogs: Record<string, string[]>;
  onQuickAdd: (text: string, toToday: boolean, tag: TaskTag) => void;
  onToggleTask: (taskId: string) => void;
  onDeferTask: (taskId: string, target: 'tomorrow' | 'inbox') => void;
  onSelectTask: (task: ScheduledTask) => void;
  onSelectEvent: (event: LessonBlock) => void;
  onToggleHabit: (habitId: string) => void;
  onOpenHabitSettings: () => void;
  onOpenScheduleTab: () => void;
}

export const TodayView: React.FC<TodayViewProps> = ({
  calendarEvents,
  tasks,
  habits,
  habitLogs,
  onQuickAdd,
  onToggleTask,
  onDeferTask,
  onSelectTask,
  onSelectEvent,
  onToggleHabit,
  onOpenHabitSettings,
  onOpenScheduleTab,
}) => {
  const today = todayISO();
  const [inputText, setInputText] = useState('');
  const [directToToday, setDirectToToday] = useState(true);
  const [selectedTag, setSelectedTag] = useState<TaskTag>('Учёба');

  const last7Days = useMemo(() => getLastNDays(today, 7), [today]);
  const todayHabitIds = habitLogs[today] || [];

  const visibleHabits = useMemo(
    () => habits.filter((h) => !h.hidden).sort((a, b) => a.order - b.order),
    [habits]
  );

  const todayCalendar = useMemo(
    () =>
      calendarEvents
        .filter((l) => l.date === today)
        .sort((a, b) => (timeToMinutes(a.startTime) ?? 0) - (timeToMinutes(b.startTime) ?? 0)),
    [calendarEvents, today]
  );

  const todayTasks = useMemo(
    () =>
      tasks
        .filter((t) => t.date === today)
        .sort((a, b) => (timeToMinutes(a.startTime) ?? 1400) - (timeToMinutes(b.startTime) ?? 1400)),
    [tasks, today]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim()) return;
    onQuickAdd(inputText, directToToday, selectedTag);
    setInputText('');
  };

  return (
    <div className="space-y-5 pb-8">
      {/* 1. Quick Capture Bar */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] p-3 transition-colors">
        <form onSubmit={handleSubmit}>
          <div className="flex items-center gap-2">
            <input
              type="text"
              placeholder={
                directToToday
                  ? 'Напр.: завтра в 16:00 стрижка или купить ватман...'
                  : 'Сохранить идею во входящие без слота...'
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
                onClick={() => setDirectToToday(true)}
                className={`px-2.5 py-1 rounded-lg text-[12px] font-medium transition-colors ${
                  directToToday
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-tertiary)]'
                }`}
              >
                Авторазбор + iCloud
              </button>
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

      {/* 1.5 Live Now / Next Countdown Banner (Structured-style) */}
      <NowBanner calendarEvents={calendarEvents} tasks={tasks} />

      {/* 2. Dedicated Calendar Schedule Section ("По календарю сегодня") */}
      <section>
        <div className="flex items-center justify-between mb-2 px-0.5">
          <div className="flex items-center gap-1.5">
            <CalendarDays className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
            <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              По календарю сегодня ({todayCalendar.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={onOpenScheduleTab}
            className="text-[12px] font-medium text-[var(--accent)] flex items-center gap-0.5 py-0.5 px-1.5 -mr-1.5 rounded-lg active:bg-[var(--accent-soft)]"
          >
            <span>Все дни</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {todayCalendar.length === 0 ? (
          <button
            type="button"
            onClick={onOpenScheduleTab}
            className="w-full rounded-2xl border border-[var(--border)] bg-[var(--bg-subtle)]/60 px-3.5 py-2.5 flex items-center justify-between gap-2 text-left active:bg-[var(--bg-subtle)]"
          >
            <span className="text-[13px] text-[var(--text-secondary)]">
              Жёстких пар и встреч сегодня нет — день свободен
            </span>
            <span className="text-[11.5px] text-[var(--text-tertiary)] shrink-0">
              Неделя →
            </span>
          </button>
        ) : (
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] divide-y divide-[var(--border)]">
            {todayCalendar.map((ev) => {
              const editable = ev.source === 'manual';
              const RowTag = editable ? 'button' : 'div';
              return (
                <RowTag
                  key={ev.id}
                  {...(editable
                    ? {
                        type: 'button' as const,
                        onClick: () => onSelectEvent(ev),
                      }
                    : {})}
                  className={`w-full px-3.5 py-2.5 flex items-center gap-3 text-left ${
                    editable ? 'active:bg-[var(--bg-subtle)]/70 transition-colors' : ''
                  }`}
                >
                  <div className="w-[86px] shrink-0 text-[12px] font-semibold tabular-nums text-[var(--text-secondary)]">
                    {ev.startTime}–{ev.endTime}
                  </div>
                  <div className="h-6 w-[2.5px] rounded-full bg-[var(--accent)] shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="text-[14px] font-medium text-[var(--text)] truncate">
                      {ev.title}
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-[var(--text-tertiary)] mt-0.5">
                      <span>{SOURCE_LABEL[ev.source || 'icloud']}</span>
                      {ev.location && (
                        <span className="flex items-center gap-0.5 truncate">
                          <MapPin className="w-2.5 h-2.5 shrink-0" />
                          {ev.location}
                        </span>
                      )}
                    </div>
                  </div>
                  {editable ? (
                    <Pencil className="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0 opacity-70" />
                  ) : (
                    <Lock className="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0 opacity-50" />
                  )}
                </RowTag>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. Flexible Task Slots ("Слоты задач") */}
      <section>
        <div className="flex items-baseline justify-between mb-2 px-0.5">
          <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Мои слоты задач
          </h2>
          <span className="text-[12px] tabular-nums text-[var(--text-tertiary)]">
            {todayTasks.filter((t) => t.done).length}/{todayTasks.length} выполнено
          </span>
        </div>

        {todayTasks.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border-strong)] px-4 py-6 text-center">
            <p className="text-[14px] text-[var(--text-secondary)]">
              На сегодня задач в слотах пока нет
            </p>
            <p className="text-[12px] text-[var(--text-tertiary)] mt-0.5">
              Добавьте сверху («Сразу на сегодня») или перекиньте из «Входящих»
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {todayTasks.map((task) => {
              const subTotal = task.subtasks.length;
              const subDone = task.subtasks.filter((s) => s.done).length;

              return (
                <div
                  key={task.id}
                  className={`rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-1.5 flex items-center gap-1 transition-opacity ${
                    task.done ? 'opacity-60' : ''
                  }`}
                >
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

      {/* 4. Compact Habits Block */}
      <section>
        <div className="flex items-center justify-between mb-2 px-0.5">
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
