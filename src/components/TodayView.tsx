import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  CalendarDays,
  CalendarRange,
  Check,
  ChevronRight,
  Lock,
  MapPin,
  Pencil,
  Plus,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import {
  CalendarSource,
  DeadlineItem,
  HabitConfig,
  LessonBlock,
  ScheduledTask,
  TaskTag,
} from '../types';
import {
  computeFreeWindowsForDay,
  daysUntil,
  formatDurationRu,
  getLastNDays,
  timeToMinutes,
  todayISO,
} from '../lib/dates';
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
  deadlines: DeadlineItem[];
  habits: HabitConfig[];
  habitLogs: Record<string, string[]>;
  quickInputRef?: React.RefObject<HTMLInputElement | null>;
  onQuickAdd: (text: string, autoPlace: boolean, tag: TaskTag) => void;
  onToggleTask: (taskId: string) => void;
  onDeferTask: (taskId: string, target: 'tomorrow' | 'inbox') => void;
  onMoveTaskToToday: (taskId: string) => void;
  onSelectTask: (task: ScheduledTask) => void;
  onSelectEvent: (event: LessonBlock) => void;
  onToggleHabit: (habitId: string) => void;
  onOpenHabitSettings: () => void;
  onOpenScheduleTab: () => void;
  onOpenDeadlinesTab: () => void;
}

export const TodayView: React.FC<TodayViewProps> = ({
  calendarEvents,
  tasks,
  deadlines,
  habits,
  habitLogs,
  quickInputRef,
  onQuickAdd,
  onToggleTask,
  onDeferTask,
  onMoveTaskToToday,
  onSelectTask,
  onSelectEvent,
  onToggleHabit,
  onOpenHabitSettings,
  onOpenScheduleTab,
  onOpenDeadlinesTab,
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

  const overdueTasks = useMemo(
    () =>
      tasks
        .filter((t) => !t.done && t.date < today)
        .sort((a, b) =>
          a.date === b.date
            ? (timeToMinutes(a.startTime) ?? 1400) - (timeToMinutes(b.startTime) ?? 1400)
            : a.date.localeCompare(b.date)
        ),
    [tasks, today]
  );

  const todayTasks = useMemo(
    () =>
      tasks
        .filter((t) => t.date === today)
        .sort((a, b) => (timeToMinutes(a.startTime) ?? 1400) - (timeToMinutes(b.startTime) ?? 1400)),
    [tasks, today]
  );

  const freeWindowsToday = useMemo(
    () => computeFreeWindowsForDay(today, todayCalendar, todayTasks, 60).slice(0, 3),
    [today, todayCalendar, todayTasks]
  );

  const nearestDeadlines = useMemo(
    () =>
      deadlines
        .filter((d) => !d.done)
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
        .slice(0, 3),
    [deadlines]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim()) return;
    onQuickAdd(inputText, directToToday, selectedTag);
    setInputText('');
  };

  return (
    <div className="pb-8 lg:grid lg:grid-cols-12 lg:gap-6 lg:items-start space-y-5 lg:space-y-0">
      {/* LEFT / PRIMARY COLUMN */}
      <div className="lg:col-span-7 space-y-5">
        {/* 1. Quick Capture Bar */}
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] p-3 transition-colors">
          <form onSubmit={handleSubmit}>
            <div className="flex items-center gap-2">
              <input
                ref={quickInputRef}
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
              <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[10.5px] font-medium text-[var(--text-tertiary)]">
                Ctrl+K
              </kbd>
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

        {/* 1.5 Live Now / Next Countdown Banner */}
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
              className="w-full rounded-2xl border border-[var(--border)] bg-[var(--bg-subtle)]/60 px-3.5 py-2.5 flex items-center justify-between gap-2 text-left active:bg-[var(--bg-subtle)] hover:bg-[var(--bg-subtle)]/90 transition-colors"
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
                      editable
                        ? 'hover:bg-[var(--bg-subtle)]/50 active:bg-[var(--bg-subtle)]/80 transition-colors cursor-pointer first:rounded-t-2xl last:rounded-b-2xl'
                        : ''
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

        {/* 2.5 Overdue Tasks ("Просрочено") */}
        {overdueTasks.length > 0 && (
          <section>
            <div className="flex items-baseline justify-between mb-2 px-0.5">
              <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--terra)]">
                Просрочено ({overdueTasks.length})
              </h2>
            </div>
            <div className="space-y-2">
              {overdueTasks.map((task) => (
                <div
                  key={task.id}
                  className="rounded-2xl border border-[var(--terra)]/35 bg-[var(--bg-elevated)] px-2 py-1.5 flex items-center gap-1"
                >
                  <button
                    type="button"
                    onClick={() => onToggleTask(task.id)}
                    aria-label="Отметить выполненным"
                    className="h-11 w-11 shrink-0 flex items-center justify-center rounded-xl active:bg-[var(--bg-subtle)]"
                  >
                    <span className="h-5.5 w-5.5 rounded-full border border-[var(--terra)] bg-transparent flex items-center justify-center" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectTask(task)}
                    className="flex-1 min-w-0 text-left py-1.5 pr-1"
                  >
                    <div className="flex items-center gap-2 mb-0.5">
                      <span className="text-[11.5px] font-medium tabular-nums text-[var(--terra)]">
                        {task.date}
                        {task.startTime ? ` · ${task.startTime}` : ''}
                      </span>
                      <span
                        className={`px-2 py-0.2 rounded-md text-[11px] font-medium ${TAG_STYLE[task.tag]}`}
                      >
                        {task.tag}
                      </span>
                    </div>
                    <div className="text-[14.5px] font-medium text-[var(--text)] leading-snug">
                      {task.title}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onMoveTaskToToday(task.id)}
                    className="h-9 px-2.5 shrink-0 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] text-[12px] font-medium active:scale-96"
                  >
                    На сегодня
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 3. Flexible Task Slots ("Мои слоты задач") */}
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
                Напишите в поле сверху или скажите голосом боту — слот подберётся сам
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
      </div>

      {/* RIGHT / SECONDARY COLUMN (Stacks below on iPhone, side-by-side on Desktop) */}
      <div className="lg:col-span-5 space-y-5">
        {/* 4. Compact Habits Block */}
        <section>
          <div className="flex items-center justify-between mb-2 px-0.5">
            <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              Привычки и ритм
            </h2>
            <button
              type="button"
              onClick={onOpenHabitSettings}
              className="text-[12px] text-[var(--text-secondary)] flex items-center gap-1 py-1 px-1.5 -mr-1.5 rounded-lg active:bg-[var(--bg-subtle)] hover:text-[var(--text)]"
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
                  className="w-full px-3.5 py-2.5 min-h-[54px] flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-subtle)]/40 active:bg-[var(--bg-subtle)]/70 transition-colors first:rounded-t-2xl last:rounded-b-2xl"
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

        {/* 5. Desktop Quick-Glance Free Windows & Deadlines Cards */}
        <section className="hidden lg:block">
          <div className="flex items-center justify-between mb-2 px-0.5">
            <div className="flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
              <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                Свободные окна сегодня
              </h2>
            </div>
            <button
              type="button"
              onClick={onOpenScheduleTab}
              className="text-[12px] font-medium text-[var(--accent)] hover:underline"
            >
              Карта дня →
            </button>
          </div>
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] divide-y divide-[var(--border)]">
            {freeWindowsToday.length === 0 ? (
              <div className="px-3.5 py-3 text-[13px] text-[var(--text-tertiary)]">
                Свободных окон от 1 часа сегодня больше нет
              </div>
            ) : (
              freeWindowsToday.map((fw) => (
                <button
                  key={`${fw.startTime}-${fw.endTime}`}
                  type="button"
                  onClick={onOpenScheduleTab}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between text-left hover:bg-[var(--bg-subtle)]/50 transition-colors first:rounded-t-2xl last:rounded-b-2xl"
                >
                  <span className="text-[13px] font-semibold tabular-nums text-[var(--text)]">
                    {fw.startTime}–{fw.endTime}
                  </span>
                  <span className="text-[12px] text-[var(--text-secondary)]">
                    {formatDurationRu(fw.durationMins)} свободно
                  </span>
                </button>
              ))
            )}
          </div>
        </section>

        <section className="hidden lg:block">
          <div className="flex items-center justify-between mb-2 px-0.5">
            <div className="flex items-center gap-1.5">
              <CalendarRange className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
              <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                Ближайшие сдачи
              </h2>
            </div>
            <button
              type="button"
              onClick={onOpenDeadlinesTab}
              className="text-[12px] font-medium text-[var(--accent)] hover:underline"
            >
              Все ({deadlines.filter((d) => !d.done).length}) →
            </button>
          </div>
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] divide-y divide-[var(--border)]">
            {nearestDeadlines.length === 0 ? (
              <div className="px-3.5 py-3 text-[13px] text-[var(--text-tertiary)]">
                Активных дедлайнов пока нет
              </div>
            ) : (
              nearestDeadlines.map((dl) => {
                const diff = daysUntil(today, dl.dueDate);
                const badge =
                  diff < 0
                    ? 'просрочено'
                    : diff === 0
                    ? 'сегодня'
                    : diff === 1
                    ? 'завтра'
                    : `${diff} дн.`;
                return (
                  <button
                    key={dl.id}
                    type="button"
                    onClick={onOpenDeadlinesTab}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-subtle)]/50 transition-colors first:rounded-t-2xl last:rounded-b-2xl"
                  >
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-medium text-[var(--text)] truncate">
                        {dl.title}
                      </div>
                      <div className="text-[11.5px] tabular-nums text-[var(--text-tertiary)]">
                        {dl.dueDate} · {dl.size}
                      </div>
                    </div>
                    <span
                      className={`text-[11.5px] font-medium tabular-nums shrink-0 px-2 py-0.5 rounded-md ${
                        diff <= 2
                          ? 'bg-[var(--terra-soft)] text-[var(--terra)]'
                          : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {badge}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
