import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  CalendarRange,
  Check,
  ChevronRight,
  Clock,
  Lock,
  MapPin,
  Moon,
  Pencil,
  Plus,
  SlidersHorizontal,
  Star,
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
  computeDayRealism,
  computeFreeWindowsForDay,
  daysUntil,
  formatDurationRu,
  FreeWindow,
  getLastNDays,
  minutesToTime,
  parseLocalISO,
  timeToMinutes,
  todayISO,
} from '../lib/dates';
import { FocusTimerController } from '../hooks/useFocusTimer';
import { NowBanner } from './NowBanner';
import { SwipeableTaskRow } from './SwipeableTaskRow';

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

type TimelineRow =
  | { kind: 'event'; sortMins: number; event: LessonBlock }
  | { kind: 'task'; sortMins: number; task: ScheduledTask }
  | { kind: 'free'; sortMins: number; window: FreeWindow }
  | { kind: 'now'; sortMins: number; label: string };

interface TodayViewProps {
  calendarEvents: LessonBlock[];
  tasks: ScheduledTask[];
  deadlines: DeadlineItem[];
  habits: HabitConfig[];
  habitLogs: Record<string, string[]>;
  focusTimer: FocusTimerController;
  quickInputRef?: React.RefObject<HTMLInputElement | null>;
  onQuickAdd: (text: string, autoPlace: boolean, tag: TaskTag) => void;
  onToggleTask: (taskId: string) => void;
  onDeferTask: (taskId: string, target: 'tomorrow' | 'inbox') => void;
  onDeferTaskIds: (taskIds: string[]) => void;
  onMoveTaskToToday: (taskId: string) => void;
  onSelectTask: (task: ScheduledTask) => void;
  onSelectTaskById: (taskId: string) => void;
  onSelectEvent: (event: LessonBlock) => void;
  onToggleHabit: (habitId: string) => void;
  onOpenHabitSettings: () => void;
  onOpenScheduleTab: () => void;
  onOpenDeadlinesTab: () => void;
  onOpenEveningCheckIn: () => void;
}

export const TodayView: React.FC<TodayViewProps> = ({
  calendarEvents,
  tasks,
  deadlines,
  habits,
  habitLogs,
  focusTimer,
  quickInputRef,
  onQuickAdd,
  onToggleTask,
  onDeferTask,
  onDeferTaskIds,
  onMoveTaskToToday,
  onSelectTask,
  onSelectTaskById,
  onSelectEvent,
  onToggleHabit,
  onOpenHabitSettings,
  onOpenScheduleTab,
  onOpenDeadlinesTab,
  onOpenEveningCheckIn,
}) => {
  const today = todayISO();
  const [inputText, setInputText] = useState('');
  const [inputFocused, setInputFocused] = useState(false);
  const [directToToday, setDirectToToday] = useState(true);
  const [selectedTag, setSelectedTag] = useState<TaskTag>('Учёба');
  const [filterMode, setFilterMode] = useState<'all' | 'tasks'>('all');
  const [nowMins, setNowMins] = useState(() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  });

  useEffect(() => {
    const tick = () => {
      const d = new Date();
      setNowMins(d.getHours() * 60 + d.getMinutes());
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') tick();
    };
    const id = window.setInterval(tick, 30000);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pageshow', tick);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pageshow', tick);
      window.removeEventListener('focus', tick);
    };
  }, []);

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

  const freeWindowsToday = useMemo(() => {
    const nowDate = parseLocalISO(today);
    nowDate.setHours(Math.floor(nowMins / 60), nowMins % 60, 0, 0);
    return computeFreeWindowsForDay(today, todayCalendar, todayTasks, 60, nowDate).slice(0, 3);
  }, [today, todayCalendar, todayTasks, nowMins]);

  const realism = useMemo(() => {
    const nowDate = parseLocalISO(today);
    nowDate.setHours(Math.floor(nowMins / 60), nowMins % 60, 0, 0);
    return computeDayRealism(today, todayCalendar, todayTasks, nowDate);
  }, [today, todayCalendar, todayTasks, nowMins]);

  const starredToday = useMemo(() => todayTasks.filter((t) => t.starred), [todayTasks]);
  const starredDoneCount = useMemo(
    () => starredToday.filter((t) => t.done).length,
    [starredToday]
  );

  const timelineRows = useMemo<TimelineRow[]>(() => {
    const list: TimelineRow[] = [];

    if (filterMode === 'all') {
      for (const ev of todayCalendar) {
        list.push({
          kind: 'event',
          sortMins: timeToMinutes(ev.startTime) ?? 540,
          event: ev,
        });
      }
      for (const fw of freeWindowsToday) {
        list.push({
          kind: 'free',
          sortMins: (timeToMinutes(fw.startTime) ?? 540) + 0.4,
          window: fw,
        });
      }
    }

    for (const t of todayTasks) {
      list.push({
        kind: 'task',
        sortMins: timeToMinutes(t.startTime) ?? 1380,
        task: t,
      });
    }

    if (list.length > 0 && nowMins >= 7 * 60 && nowMins <= 23 * 60 + 30) {
      list.push({
        kind: 'now',
        sortMins: nowMins + 0.1,
        label: minutesToTime(nowMins),
      });
    }

    list.sort((a, b) => a.sortMins - b.sortMins);
    return list;
  }, [filterMode, todayCalendar, todayTasks, freeWindowsToday, nowMins]);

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

  const showCaptureControls = inputFocused || inputText.trim().length > 0;
  const isEvening = nowMins >= 18 * 60;
  const doneCount = todayTasks.filter((t) => t.done).length;

  return (
    <div className="pb-8 lg:grid lg:grid-cols-12 lg:gap-6 lg:items-start space-y-6 lg:space-y-0">
      {/* LEFT / PRIMARY COLUMN */}
      <div className="lg:col-span-7 space-y-5">
        {/* Desktop compact 1-line Quick Capture (mobile uses floating thumb-zone '+' FAB) */}
        <section className="hidden lg:block rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] p-3 transition-colors">
          <form onSubmit={handleSubmit}>
            <div className="flex items-center gap-2">
              <input
                ref={quickInputRef}
                type="text"
                placeholder={
                  directToToday
                    ? 'Завтра в 16:00 стрижка или купить ватман...'
                    : 'Идея во входящие без слота...'
                }
                value={inputText}
                onFocus={() => setInputFocused(true)}
                onBlur={() => {
                  window.setTimeout(() => setInputFocused(false), 160);
                }}
                onChange={(e) => setInputText(e.target.value)}
                className="flex-1 bg-transparent py-1.5 px-2 text-[var(--text)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
              />
              <kbd className="font-mono-num inline-flex items-center px-2 py-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[11px] text-[var(--text-tertiary)]">
                Ctrl+K
              </kbd>
              <button
                type="submit"
                disabled={!inputText.trim()}
                aria-label="Добавить"
                className="h-10 w-10 shrink-0 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] flex items-center justify-center disabled:opacity-30 active:scale-95 transition-transform"
              >
                <Plus className="w-4 h-4" strokeWidth={2} />
              </button>
            </div>

            {showCaptureControls && (
              <div className="mt-2 pt-2 border-t border-[var(--border)] flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setDirectToToday(true)}
                    className={`px-2.5 py-1 rounded-lg text-[12px] font-medium transition-colors ${
                      directToToday
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'text-[var(--text-tertiary)] hover:text-[var(--text)]'
                    }`}
                  >
                    Авторазбор + iCloud
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setDirectToToday(false)}
                    className={`px-2.5 py-1 rounded-lg text-[12px] font-medium transition-colors ${
                      !directToToday
                        ? 'bg-[var(--bg-subtle)] text-[var(--text)]'
                        : 'text-[var(--text-tertiary)] hover:text-[var(--text)]'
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
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setSelectedTag(tg)}
                      className={`px-2 py-1 rounded-lg text-[11.5px] font-medium transition-colors ${
                        selectedTag === tg
                          ? TAG_STYLE[tg]
                          : 'text-[var(--text-tertiary)] hover:text-[var(--text)]'
                      }`}
                    >
                      {tg}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </form>
        </section>

        {/* Live Focus Timer / Now / Upcoming Banner */}
        <NowBanner
          calendarEvents={calendarEvents}
          tasks={tasks}
          focusTimer={focusTimer}
          onOpenFocusTask={onSelectTaskById}
        />

        {/* Overdue Tasks ("Просрочено") */}
        {overdueTasks.length > 0 && (
          <section className="space-y-2">
            <div className="flex items-baseline justify-between px-1">
              <h2 className="text-[14px] font-medium text-[var(--terra)]">
                Просрочено ({overdueTasks.length})
              </h2>
            </div>
            <div className="space-y-2">
              {overdueTasks.map((task) => (
                <div
                  key={task.id}
                  className="rounded-2xl border border-[var(--terra)]/35 bg-[var(--bg-elevated)] px-2 py-2 flex items-center gap-2"
                >
                  <button
                    type="button"
                    onClick={() => onToggleTask(task.id)}
                    aria-label="Отметить выполненным"
                    className="h-11 w-11 shrink-0 flex items-center justify-center rounded-xl active:bg-[var(--bg-subtle)] transition-colors"
                  >
                    <span className="h-5 w-5 rounded-full border border-[var(--terra)] bg-transparent" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectTask(task)}
                    className="flex-1 min-w-0 text-left py-1"
                  >
                    <div className="flex items-center gap-2 mb-0.5">
                      <span className="font-mono-num text-[12px] text-[var(--terra)]">
                        {task.date}
                        {task.startTime ? ` · ${task.startTime}` : ''}
                      </span>
                      <span className={`px-2 py-0.5 rounded-md text-[11px] font-medium ${TAG_STYLE[task.tag]}`}>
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
                    className="min-h-[40px] px-3 shrink-0 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] text-[12.5px] font-medium active:scale-95 transition-transform"
                  >
                    На сегодня
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Sunsama Workload Realism Guard */}
        {realism.overloadMins >= 30 && realism.overflowTaskIds.length > 0 && (
          <section className="rounded-2xl border border-[var(--warn)]/40 bg-[var(--bg-elevated)] px-3.5 py-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertTriangle
                className="w-4 h-4 text-[var(--warn)] shrink-0"
                strokeWidth={1.75}
              />
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-[var(--text)] leading-snug">
                  План превышает свободное время на ~{formatDurationRu(realism.overloadMins)}
                </div>
                <div className="text-[11.5px] text-[var(--text-tertiary)] truncate">
                  Главные фокусы останутся на сегодня, хвост перенесётся на завтра
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onDeferTaskIds(realism.overflowTaskIds)}
              className="min-h-[44px] px-3 rounded-xl bg-[var(--warn-soft)] text-[var(--warn)] text-[12.5px] font-medium shrink-0 active:scale-95 transition-transform"
            >
              Разгрузить ({realism.overflowTaskIds.length})
            </button>
          </section>
        )}

        {/* Unified Architectural Day Timeline */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="inline-flex rounded-xl bg-[var(--bg-subtle)] p-1 border border-[var(--border)]">
                <button
                  type="button"
                  onClick={() => setFilterMode('all')}
                  className={`px-3 py-1 rounded-lg text-[12.5px] font-medium transition-colors ${
                    filterMode === 'all'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  Лента дня
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode('tasks')}
                  className={`px-3 py-1 rounded-lg text-[12.5px] font-medium transition-colors ${
                    filterMode === 'tasks'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  Задачи ({doneCount}/{todayTasks.length})
                </button>
              </div>
              {starredToday.length > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--warn-soft)] text-[var(--warn)] font-mono-num text-[11.5px] font-medium">
                  <Star className="w-3 h-3 fill-current" strokeWidth={1.75} />
                  {starredDoneCount}/{starredToday.length}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onOpenEveningCheckIn}
                className={`min-h-[44px] h-11 px-3 rounded-xl text-[12.5px] font-medium flex items-center gap-1.5 transition-colors ${
                  isEvening
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
                }`}
              >
                <Moon className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>Итог дня</span>
              </button>
            </div>
          </div>

          {timelineRows.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[var(--border-strong)] px-4 py-8 text-center">
              <p className="text-[14px] font-medium text-[var(--text-secondary)]">
                День свободен — пар, встреч и задач пока нет
              </p>
              <p className="text-[12.5px] text-[var(--text-tertiary)] mt-1">
                Нажми «+» или отправь голосовое боту — слот подберётся сам
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {timelineRows.map((row) => {
                if (row.kind === 'now') {
                  return (
                    <div
                      key="now-marker"
                      className="flex items-center gap-3 py-1 px-1"
                      aria-label={`Сейчас ${row.label}`}
                    >
                      <span className="w-14 shrink-0 font-mono-num text-[11.5px] font-medium text-[var(--accent)] text-right">
                        {row.label}
                      </span>
                      <span className="h-2 w-2 rounded-full bg-[var(--accent)] shrink-0" />
                      <div className="flex-1 h-px bg-[var(--accent)]/45" />
                      <span className="text-[11px] font-medium text-[var(--accent)] shrink-0">
                        Сейчас
                      </span>
                    </div>
                  );
                }

                if (row.kind === 'event') {
                  const { event } = row;
                  const editable = event.source === 'manual';
                  const RowTag = editable ? 'button' : 'div';
                  return (
                    <div key={event.id} className="flex items-stretch gap-3">
                      <div className="w-14 shrink-0 pt-3 text-right font-mono-num text-[11.5px] leading-tight text-[var(--text-secondary)]">
                        <div>{event.startTime}</div>
                        <div className="text-[var(--text-tertiary)]">{event.endTime}</div>
                      </div>
                      <RowTag
                        {...(editable
                          ? { type: 'button' as const, onClick: () => onSelectEvent(event) }
                          : {})}
                        className={`flex-1 min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--bg-subtle)]/70 px-4 py-3 flex items-center gap-3 text-left ${
                          editable
                            ? 'hover:bg-[var(--bg-subtle)] active:bg-[var(--bg-muted)] transition-colors cursor-pointer'
                            : ''
                        }`}
                      >
                        <CalendarDays className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.75} />
                        <div className="flex-1 min-w-0">
                          <div className="text-[14.5px] font-medium text-[var(--text)] truncate">
                            {event.title}
                          </div>
                          <div className="flex items-center gap-2 text-[11.5px] text-[var(--text-tertiary)] mt-0.5">
                            <span>{SOURCE_LABEL[event.source || 'icloud']}</span>
                            {event.location && (
                              <span className="flex items-center gap-1 truncate">
                                <MapPin className="w-3 h-3 shrink-0" strokeWidth={1.75} />
                                {event.location}
                              </span>
                            )}
                          </div>
                        </div>
                        {editable ? (
                          <Pencil className="w-4 h-4 text-[var(--text-tertiary)] shrink-0" strokeWidth={1.75} />
                        ) : (
                          <Lock className="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0 opacity-60" strokeWidth={1.75} />
                        )}
                      </RowTag>
                    </div>
                  );
                }

                if (row.kind === 'free') {
                  const { window: fw } = row;
                  return (
                    <div
                      key={`fw-${fw.startTime}-${fw.endTime}`}
                      className="flex items-center gap-3"
                    >
                      <div className="w-14 shrink-0 text-right font-mono-num text-[11px] text-[var(--text-tertiary)]">
                        {fw.startTime}
                      </div>
                      <button
                        type="button"
                        onClick={onOpenScheduleTab}
                        className="flex-1 min-h-[40px] rounded-xl border border-dashed border-[var(--border-strong)] px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-subtle)]/50 transition-colors"
                      >
                        <span className="flex items-center gap-2 text-[12.5px] text-[var(--text-secondary)]">
                          <Clock className="w-3.5 h-3.5 text-[var(--text-tertiary)]" strokeWidth={1.75} />
                          <span>Свободно {formatDurationRu(fw.durationMins)}</span>
                        </span>
                        <span className="font-mono-num text-[11.5px] text-[var(--text-tertiary)]">
                          {fw.startTime}–{fw.endTime}
                        </span>
                      </button>
                    </div>
                  );
                }

                const { task } = row;
                const subTotal = task.subtasks.length;
                const subDone = task.subtasks.filter((s) => s.done).length;

                return (
                  <div key={task.id} className="flex items-stretch gap-3">
                    <div className="w-14 shrink-0 pt-3 text-right font-mono-num text-[11.5px] leading-tight text-[var(--text-secondary)]">
                      {task.startTime ? (
                        <>
                          <div>{task.startTime}</div>
                          {task.endTime && (
                            <div className="text-[var(--text-tertiary)]">{task.endTime}</div>
                          )}
                        </>
                      ) : (
                        <div className="text-[var(--text-tertiary)]">слот</div>
                      )}
                    </div>

                    <div className="flex-1 min-w-0">
                      <SwipeableTaskRow
                        done={task.done}
                        onComplete={() => onToggleTask(task.id)}
                        onDeferTomorrow={() => onDeferTask(task.id, 'tomorrow')}
                      >
                        <div
                          className={`rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] px-2 py-2 flex items-center gap-1 transition-opacity ${
                            task.done ? 'opacity-60' : ''
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => onToggleTask(task.id)}
                            aria-label={task.done ? 'Снять отметку' : 'Отметить выполненным'}
                            className="h-11 w-11 shrink-0 flex items-center justify-center rounded-xl active:bg-[var(--bg-subtle)] transition-colors"
                          >
                            <span
                              className={`h-5 w-5 rounded-full border flex items-center justify-center transition-colors ${
                                task.done
                                  ? 'bg-[var(--ok)] border-[var(--ok)] text-white'
                                  : 'border-[var(--border-strong)] bg-transparent'
                              }`}
                            >
                              {task.done && <Check className="w-3.5 h-3.5" strokeWidth={2.5} />}
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => onSelectTask(task)}
                            className="flex-1 min-w-0 text-left py-1 pr-1"
                          >
                            <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                              <span
                                className={`px-2 py-0.5 rounded-md text-[11px] font-medium ${TAG_STYLE[task.tag]}`}
                              >
                                {task.tag}
                              </span>
                              {task.starred && (
                                <span
                                  title="Главный фокус дня"
                                  className="inline-flex items-center text-[var(--warn)]"
                                >
                                  <Star className="w-3.5 h-3.5 fill-current" strokeWidth={1.75} />
                                </span>
                              )}
                              {subTotal > 0 && (
                                <span className="font-mono-num text-[11px] text-[var(--text-tertiary)]">
                                  {subDone}/{subTotal}
                                </span>
                              )}
                              {(task.focusMinutes || 0) > 0 && (
                                <span className="font-mono-num text-[11px] text-[var(--accent)]">
                                  {formatDurationRu(task.focusMinutes || 0)}
                                </span>
                              )}
                            </div>
                            <div
                              className={`text-[15px] leading-snug ${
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
                              title="Перенести на завтра"
                              aria-label="Перенести на завтра"
                              className="h-11 w-11 shrink-0 flex items-center justify-center rounded-xl text-[var(--text-tertiary)] hover:text-[var(--text)] active:bg-[var(--bg-subtle)] transition-colors"
                            >
                              <ArrowRight className="w-4 h-4" strokeWidth={1.75} />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onSelectTask(task)}
                              aria-label="Открыть"
                              className="h-11 w-10 shrink-0 flex items-center justify-center text-[var(--text-tertiary)]"
                            >
                              <ChevronRight className="w-4 h-4" strokeWidth={1.75} />
                            </button>
                          )}
                        </div>
                      </SwipeableTaskRow>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* RIGHT / SECONDARY COLUMN */}
      <div className="lg:col-span-5 space-y-6">
        {/* Habits Block */}
        <section>
          <div className="flex items-center justify-between mb-2 px-1">
            <h2 className="text-[14px] font-medium text-[var(--text-secondary)]">
              Привычки и ритм
            </h2>
            <button
              type="button"
              onClick={onOpenHabitSettings}
              className="text-[12.5px] text-[var(--text-secondary)] flex items-center gap-1.5 py-1 px-2 -mr-2 rounded-lg active:bg-[var(--bg-subtle)] hover:text-[var(--text)] transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Настроить</span>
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
                  ? `${count7}/${habit.targetPerWeek} нед.`
                  : `${count7}/7`;

              return (
                <button
                  key={habit.id}
                  type="button"
                  onClick={() => onToggleHabit(habit.id)}
                  className="w-full px-4 py-3 min-h-[56px] flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-subtle)]/40 active:bg-[var(--bg-subtle)]/70 transition-colors first:rounded-t-2xl last:rounded-b-2xl"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className={`h-6 w-6 rounded-full border flex items-center justify-center shrink-0 transition-colors ${
                        doneToday
                          ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                          : targetReached && habit.frequency === 'weekly'
                          ? 'border-[var(--ok)] bg-[var(--ok-soft)] text-[var(--ok)]'
                          : 'border-[var(--border-strong)] bg-transparent'
                      }`}
                    >
                      {doneToday && <Check className="w-3.5 h-3.5" strokeWidth={2.5} />}
                    </span>
                    <div className="min-w-0">
                      <div className="text-[14px] font-medium text-[var(--text)] truncate">
                        {habit.title}
                      </div>
                      {habit.subtitle && (
                        <div className="text-[12px] text-[var(--text-tertiary)] truncate">
                          {habit.subtitle}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-col items-end shrink-0 gap-1">
                    <span
                      className={`font-mono-num text-[11.5px] font-medium ${
                        targetReached ? 'text-[var(--ok)]' : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {labelRight}
                    </span>
                    <div className="flex items-center gap-[3px] sm:gap-1">
                      {last7Days.map((d) => {
                        const hit = (habitLogs[d] || []).includes(habit.id);
                        return (
                          <span
                            key={d}
                            className={`h-1.5 w-2 sm:w-2.5 rounded-full transition-colors ${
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

        {/* Desktop Nearest Deadlines */}
        <section className="hidden lg:block">
          <div className="flex items-center justify-between mb-2 px-1">
            <div className="flex items-center gap-1.5">
              <CalendarRange className="w-4 h-4 text-[var(--text-secondary)]" strokeWidth={1.75} />
              <h2 className="text-[14px] font-medium text-[var(--text-secondary)]">
                Ближайшие сдачи
              </h2>
            </div>
            <button
              type="button"
              onClick={onOpenDeadlinesTab}
              className="text-[12.5px] font-medium text-[var(--accent)] hover:underline"
            >
              Все ({deadlines.filter((d) => !d.done).length})
            </button>
          </div>
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] divide-y divide-[var(--border)]">
            {nearestDeadlines.length === 0 ? (
              <div className="px-4 py-3 text-[13px] text-[var(--text-tertiary)]">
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
                    className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-subtle)]/50 transition-colors first:rounded-t-2xl last:rounded-b-2xl"
                  >
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-medium text-[var(--text)] truncate">
                        {dl.title}
                      </div>
                      <div className="font-mono-num text-[11.5px] text-[var(--text-tertiary)]">
                        {dl.dueDate} · {dl.size}
                      </div>
                    </div>
                    <span
                      className={`font-mono-num text-[11.5px] font-medium shrink-0 px-2 py-0.5 rounded-md ${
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
