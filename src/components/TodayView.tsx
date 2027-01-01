import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Lock,
  MapPin,
  Moon,
  MoreHorizontal,
  Plus,
  Star,
} from 'lucide-react';
import {
  DeadlineItem,
  HabitConfig,
  LessonBlock,
  ScheduledTask,
  TaskTag,
} from '../types';
import {
  addDaysISO,
  daysUntil,
  formatDurationRu,
  formatRussianHeaderDate,
  formatShortDay,
  FreeWindow,
  minutesToTime,
  parseLocalISO,
  timeToMinutes,
  todayISO,
} from '../lib/dates';
import {
  computeDayOverloadSummary,
  computeDurationMinutes,
  computeRemainingFreeSummary,
  formatTasksCountRu,
  getWeekDatesStartingMonday,
  isTaskOverdue,
  resolveDayScheduleSlices,
  ScheduleSlice,
} from '../lib/viewHelpers';
import { FocusTimerController } from '../hooks/useFocusTimer';
import { useHorizontalSwipe } from '../hooks/useHorizontalSwipe';
import { NowBanner } from './NowBanner';
import { SwipeableTaskRow } from './SwipeableTaskRow';
import { HabitsMatrix } from './HabitsMatrix';
import { QuickCaptureDraft, QuickCaptureForm } from './QuickCaptureForm';

type TimelineEntry =
  | { kind: 'event'; sortMins: number; event: LessonBlock }
  | { kind: 'task'; sortMins: number; task: ScheduledTask }
  | { kind: 'free'; sortMins: number; window: FreeWindow }
  | { kind: 'now'; sortMins: number; label: string };

interface TodayViewProps {
  selectedDate: string;
  onSelectDate: (iso: string) => void;
  calendarEvents: LessonBlock[];
  tasks: ScheduledTask[];
  deadlines: DeadlineItem[];
  habits: HabitConfig[];
  habitLogs: Record<string, string[]>;
  focusTimer: FocusTimerController;
  hasCloudConfig: boolean;
  selectedTaskId: string | null;
  selectedEventId: string | null;
  quickDraft: QuickCaptureDraft;
  onChangeQuickDraft: (patch: Partial<QuickCaptureDraft>) => void;
  quickInputRef?: React.RefObject<HTMLInputElement | null>;
  onQuickAdd: (text: string, autoPlace: boolean, tag: TaskTag) => void;
  onAddTaskAtSlot: (payload: {
    title: string;
    tag: TaskTag;
    date: string;
    startTime: string;
    endTime: string;
  }) => void;
  onSubmitCapture?: (draft: QuickCaptureDraft, defaultDate?: string) => { ok: boolean; error?: string };
  onToggleTask: (taskId: string) => void;
  onDeferTask: (taskId: string, target: 'tomorrow' | 'inbox') => void;
  onDeferTaskIds: (taskIds: string[]) => void;
  onMoveTaskToToday: (taskId: string) => void;
  onSelectTask: (taskId: string, triggerEl?: HTMLElement | null) => void;
  onSelectEvent: (event: LessonBlock, triggerEl?: HTMLElement | null) => void;
  onToggleHabit: (habitId: string, dateIso: string) => void;
  onOpenHabitSettings: () => void;
  onOpenScheduleTab: (dateIso?: string) => void;
  onOpenDeadlinesTab: () => void;
  onOpenInboxTab: () => void;
  onOpenEveningCheckIn: () => void;
  onOpenFocusMode: () => void;
  onOpenMobileCapture: (presetWindow?: FreeWindow) => void;
  /** Optional desktop right column override (editor / event inspector / data status) */
  desktopRightPanel?: React.ReactNode;
  nowMins: number;
}

export const TodayView: React.FC<TodayViewProps> = ({
  selectedDate,
  onSelectDate,
  calendarEvents,
  tasks,
  deadlines,
  habits,
  habitLogs,
  focusTimer,
  hasCloudConfig,
  selectedTaskId,
  selectedEventId,
  quickDraft,
  onChangeQuickDraft,
  quickInputRef,
  onQuickAdd,
  onAddTaskAtSlot,
  onSubmitCapture,
  onToggleTask,
  onDeferTask,
  onDeferTaskIds,
  onMoveTaskToToday,
  onSelectTask,
  onSelectEvent,
  onToggleHabit,
  onOpenHabitSettings,
  onOpenScheduleTab,
  onOpenDeadlinesTab,
  onOpenInboxTab,
  onOpenEveningCheckIn,
  onOpenFocusMode,
  onOpenMobileCapture,
  desktopRightPanel,
  nowMins,
}) => {
  const today = todayISO();
  const isToday = selectedDate === today;
  const [showAllDay, setShowAllDay] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [overloadOpen, setOverloadOpen] = useState(false);
  const [overloadSelected, setOverloadSelected] = useState<Record<string, boolean>>({});
  const [habitsExpandedMob, setHabitsExpandedMob] = useState(false);
  const [overdueExpandedMob, setOverdueExpandedMob] = useState(true);
  const [rowMenuId, setRowMenuId] = useState<string | null>(null);

  const prevDateRef = useRef(selectedDate);
  const dateDirRef = useRef<'none' | 'left' | 'right'>('none');
  if (prevDateRef.current !== selectedDate) {
    dateDirRef.current = selectedDate > prevDateRef.current ? 'right' : 'left';
    prevDateRef.current = selectedDate;
  }
  const dateAnimClass =
    dateDirRef.current === 'right'
      ? 'animate-tab-from-right'
      : dateDirRef.current === 'left'
      ? 'animate-tab-from-left'
      : '';

  const daySwipe = useHorizontalSwipe({
    onSwipeLeft: () => onSelectDate(addDaysISO(selectedDate, 1)),
    onSwipeRight: () => onSelectDate(addDaysISO(selectedDate, -1)),
    enabled: true,
  });

  const { weekday, dayMonth } = formatRussianHeaderDate(selectedDate);
  const weekDates = useMemo(() => getWeekDatesStartingMonday(selectedDate), [selectedDate]);

  const nowDateObj = useMemo(() => {
    const d = parseLocalISO(today);
    d.setHours(Math.floor(nowMins / 60), nowMins % 60, 0, 0);
    return d;
  }, [today, nowMins]);

  const dayCalendar = useMemo(
    () =>
      calendarEvents
        .filter((e) => e.date === selectedDate)
        .sort((a, b) => (timeToMinutes(a.startTime) ?? 0) - (timeToMinutes(b.startTime) ?? 0)),
    [calendarEvents, selectedDate]
  );

  const dayTasks = useMemo(
    () =>
      tasks
        .filter((t) => t.date === selectedDate)
        .sort((a, b) => (timeToMinutes(a.startTime) ?? 1400) - (timeToMinutes(b.startTime) ?? 1400)),
    [tasks, selectedDate]
  );

  const overdueTasks = useMemo(
    () =>
      tasks
        .filter((t) => isTaskOverdue(t, today))
        .sort((a, b) =>
          a.date === b.date
            ? (timeToMinutes(a.startTime) ?? 1400) - (timeToMinutes(b.startTime) ?? 1400)
            : a.date.localeCompare(b.date)
        ),
    [tasks, today]
  );

  const slices = useMemo(
    () => resolveDayScheduleSlices(selectedDate, calendarEvents, tasks, isToday, nowMins),
    [selectedDate, calendarEvents, tasks, isToday, nowMins]
  );

  const freeSummary = useMemo(
    () => computeRemainingFreeSummary(selectedDate, dayCalendar, dayTasks, nowDateObj, 30),
    [selectedDate, dayCalendar, dayTasks, nowDateObj]
  );

  const realism = useMemo(
    () => computeDayOverloadSummary(selectedDate, dayCalendar, tasks, nowDateObj),
    [selectedDate, dayCalendar, tasks, nowDateObj]
  );

  const activeNowTaskId = slices.activeSlice?.kind === 'task' ? slices.activeSlice.id : null;
  const activeNowEventId = slices.activeSlice?.kind === 'event' ? slices.activeSlice.id : null;
  const doneTasks = slices.doneTasks;
  const earlierOpenTasks = slices.earlierOpenTasks;

  const timelineItems = useMemo<TimelineEntry[]>(() => {
    const list: TimelineEntry[] = [];
    for (const sl of slices.upcomingSlices) {
      if (sl.kind === 'event' && sl.event) {
        list.push({
          kind: 'event',
          sortMins: sl.relStartMins,
          event: sl.event,
        });
      } else if (sl.kind === 'task' && sl.task) {
        list.push({
          kind: 'task',
          sortMins: sl.relStartMins,
          task: sl.task,
        });
      }
    }
    for (const t of slices.unscheduledOpenTasks) {
      list.push({
        kind: 'task',
        sortMins: 1380,
        task: t,
      });
    }
    for (const fw of freeSummary.windows.slice(0, showAllDay ? 8 : 3)) {
      list.push({
        kind: 'free',
        sortMins: (timeToMinutes(fw.startTime) ?? 540) + 0.3,
        window: fw,
      });
    }
    if (showAllDay && isToday) {
      for (const evSl of slices.earlierEvents) {
        if (evSl.event) {
          list.push({
            kind: 'event',
            sortMins: evSl.relStartMins,
            event: evSl.event,
          });
        }
      }
    }
    if (isToday && nowMins >= 0 && nowMins <= 23 * 60 + 59 && (list.length > 0 || earlierOpenTasks.length > 0)) {
      list.push({
        kind: 'now',
        sortMins: nowMins + 0.1,
        label: minutesToTime(nowMins),
      });
    }
    list.sort((a, b) => a.sortMins - b.sortMins);
    return list;
  }, [
    slices.upcomingSlices,
    slices.unscheduledOpenTasks,
    slices.earlierEvents,
    freeSummary.windows,
    showAllDay,
    isToday,
    nowMins,
    earlierOpenTasks.length,
  ]);

  const hiddenPastOrActiveCount =
    (activeNowTaskId && !showAllDay ? 1 : 0) +
    (activeNowEventId && !showAllDay ? 1 : 0) +
    (!showAllDay && isToday ? slices.earlierEvents.length : 0);

  const visibleTimeline = showAllDay ? timelineItems : timelineItems.slice(0, 6);
  const hiddenRestCount = Math.max(0, timelineItems.length - visibleTimeline.length);

  const starredDay = useMemo(() => dayTasks.filter((t) => t.starred), [dayTasks]);
  const starredDoneCount = starredDay.filter((t) => t.done).length;
  const starredNotInHero = starredDay.filter((t) => t.id !== activeNowTaskId);
  const visibleHabits = useMemo(() => habits.filter((h) => !h.hidden), [habits]);
  const todayHabitDoneCount = useMemo(
    () => visibleHabits.filter((h) => (habitLogs[selectedDate] || []).includes(h.id)).length,
    [visibleHabits, habitLogs, selectedDate]
  );

  const nearestDeadlines = useMemo(
    () =>
      deadlines
        .filter((d) => !d.done)
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
        .slice(0, 3),
    [deadlines]
  );

  const openOverloadReview = () => {
    if (!overloadOpen) {
      const init: Record<string, boolean> = {};
      for (const id of realism.overflowTaskIds) init[id] = true;
      setOverloadSelected(init);
    }
    setOverloadOpen((v) => !v);
  };

  const selectedOverflowIds = realism.overflowTaskIds.filter((id) => overloadSelected[id]);
  const isEmptyDay = !slices.hasAnyOnDay;

  const renderTaskRow = (t: ScheduledTask, overrideStart?: string, overrideEnd?: string) => {
    const startDisp = overrideStart ?? t.startTime;
    const endDisp = overrideEnd ?? t.endTime;
    const tDur = computeDurationMinutes(startDisp, endDisp);
    const isSelected = selectedTaskId === t.id;
    const subDone = t.subtasks.filter((s) => s.done).length;

    return (
      <div key={t.id} className="py-0.5">
        <SwipeableTaskRow
          done={t.done}
          onComplete={() => onToggleTask(t.id)}
          onDeferTomorrow={() => onDeferTask(t.id, 'tomorrow')}
        >
          <div
            className={`group relative grid items-center gap-3 min-h-[54px] py-1.5 px-1 -mx-1 rounded-[10px] transition-colors ${
              isSelected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-subtle)]/70'
            }`}
            style={{ gridTemplateColumns: '48px 34px minmax(0, 1fr) auto' }}
          >
            <div className="text-right text-[13px] leading-[17px] tabular-nums text-[var(--text-secondary)]">
              {startDisp ? (
                <>
                  <div>{startDisp}</div>
                  {endDisp && (
                    <div className="text-[12px] text-[var(--text-tertiary)]">
                      {endDisp}
                    </div>
                  )}
                </>
              ) : (
                <span className="text-[var(--text-tertiary)]">—</span>
              )}
            </div>

            <button
              type="button"
              onClick={() => onToggleTask(t.id)}
              aria-label={
                t.done
                  ? `Вернуть задачу «${t.title}»`
                  : `Отметить выполненной задачу «${t.title}»`
              }
              aria-pressed={t.done}
              className="min-h-[44px] min-w-[34px] -mx-1 flex items-center justify-center rounded-full"
            >
              <span
                className={`w-[22px] h-[22px] rounded-full border-[1.5px] flex items-center justify-center transition-colors ${
                  t.done
                    ? 'bg-[var(--ok)] border-[var(--ok)] text-white animate-check-pop'
                    : 'border-[var(--ctrl-border)] bg-transparent'
                }`}
              >
                {t.done && <Check className="w-3.5 h-3.5" strokeWidth={2.5} />}
              </span>
            </button>

            <button
              type="button"
              onClick={(e) => onSelectTask(t.id, e.currentTarget)}
              className="min-w-0 text-left py-1"
            >
              <div className="flex items-center gap-1.5">
                <span className="text-[16px] sm:text-[15.5px] font-medium text-[var(--text)] truncate">
                  {t.title}
                </span>
                {t.starred && (
                  <Star
                    className="w-3.5 h-3.5 text-[var(--warn)] fill-current shrink-0"
                    strokeWidth={1.75}
                    aria-label="Главное"
                  />
                )}
              </div>
              <div className="text-[13px] text-[var(--text-secondary)] flex items-center gap-1.5 flex-wrap">
                <span>{t.tag}</span>
                {tDur && <span className="tabular-nums">· {formatDurationRu(tDur)}</span>}
                {t.subtasks.length > 0 && (
                  <span className="tabular-nums">
                    · Шаги {subDone}/{t.subtasks.length}
                  </span>
                )}
              </div>
            </button>

            <div className="flex items-center gap-1 relative">
              <button
                type="button"
                onClick={() => onDeferTask(t.id, 'tomorrow')}
                className="hidden sm:inline-flex min-h-[34px] px-2.5 rounded-[8px] text-[13px] font-medium text-[var(--text-secondary)] bg-[var(--bg-subtle)] hover:text-[var(--text)] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
              >
                На завтра
              </button>
              <button
                type="button"
                onClick={() => setRowMenuId(rowMenuId === t.id ? null : t.id)}
                aria-label={`Действия для «${t.title}»`}
                className="sm:hidden min-h-[44px] min-w-[40px] rounded-[10px] flex items-center justify-center text-[var(--text-tertiary)]"
              >
                <MoreHorizontal className="w-4 h-4" strokeWidth={1.75} />
              </button>
              {rowMenuId === t.id && (
                <div
                  role="menu"
                  className="absolute right-0 top-10 z-20 min-w-[168px] rounded-[12px] bg-[var(--bg-elevated)] shadow-pop p-1.5 space-y-0.5"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setRowMenuId(null);
                      onDeferTask(t.id, 'tomorrow');
                    }}
                    className="w-full min-h-[40px] px-3 rounded-[8px] text-[14px] text-[var(--text)] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <ArrowRight className="w-4 h-4" strokeWidth={1.75} />
                    <span>На завтра</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setRowMenuId(null);
                      onSelectTask(t.id);
                    }}
                    className="w-full min-h-[40px] px-3 rounded-[8px] text-[14px] text-[var(--text)] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <span>Открыть детали</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </SwipeableTaskRow>
      </div>
    );
  };

  void (null as ScheduleSlice | null);

  return (
    <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_372px] xl:gap-0 xl:h-full xl:min-h-0">
      {/* CENTER: Flexible Day Workspace */}
      <div
        {...daySwipe.handlers}
        style={{
          transform: daySwipe.offsetX ? `translate3d(${daySwipe.offsetX}px, 0, 0)` : undefined,
          transition: daySwipe.isDragging ? 'none' : 'transform 220ms var(--ease-ios)',
        }}
        className="min-w-0 xl:overflow-y-auto px-0 xl:pr-8 pt-1 lg:pt-0 pb-6 xl:pb-10 space-y-4 sm:space-y-5"
      >
        {/* Header with grouped date navigation + separate Evening Check-In button */}
        <header className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="hidden lg:flex items-center gap-2 flex-wrap">
              <h1 className="text-[30px] leading-tight font-semibold tracking-[-0.025em] text-[var(--text)]">
                {isToday ? 'Сегодня' : dayMonth}
              </h1>
              {!isToday && (
                <button
                  type="button"
                  onClick={() => onSelectDate(today)}
                  className="min-h-[32px] px-2.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[13px] font-medium"
                >
                  Вернуться в сегодня
                </button>
              )}
            </div>
            <p className="hidden lg:block text-[14.5px] text-[var(--text-secondary)] mt-0.5 tabular-nums">
              {weekday}, {dayMonth}
              {dayTasks.length > 0 ? ` · ${formatTasksCountRu(dayTasks.length)}` : ''}
            </p>
            <div className="lg:hidden flex items-center gap-2 flex-wrap">
              <span className="text-[13.5px] text-[var(--text-secondary)] tabular-nums">
                {isToday ? (dayTasks.length > 0 ? formatTasksCountRu(dayTasks.length) : 'План дня') : `${dayMonth}`}
              </span>
              {!isToday && (
                <button
                  type="button"
                  onClick={() => onSelectDate(today)}
                  className="min-h-[30px] px-2.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[12.5px] font-medium"
                >
                  Сегодня
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0 pt-0.5">
            <div
              role="group"
              aria-label="Навигация по датам"
              className="hidden sm:inline-flex items-center rounded-[10px] bg-[var(--bg-subtle)] p-[2px]"
            >
              <button
                type="button"
                onClick={() => onSelectDate(addDaysISO(selectedDate, -1))}
                aria-label="Предыдущий день"
                className="min-h-[34px] min-w-[34px] rounded-[8px] inline-flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text)] transition-colors"
              >
                <ChevronLeft className="w-4 h-4" strokeWidth={1.75} />
              </button>
              <button
                type="button"
                onClick={() => onSelectDate(today)}
                className="min-h-[34px] px-2.5 rounded-[8px] text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text)] transition-colors"
              >
                Сегодня
              </button>
              <button
                type="button"
                onClick={() => onSelectDate(addDaysISO(selectedDate, 1))}
                aria-label="Следующий день"
                className="min-h-[34px] min-w-[34px] rounded-[8px] inline-flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text)] transition-colors"
              >
                <ChevronRight className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>
            <button
              type="button"
              onClick={onOpenEveningCheckIn}
              aria-label="Итог дня"
              className="min-h-[44px] sm:min-h-[38px] px-3 rounded-[10px] bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-[var(--text)] text-[13.5px] font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <Moon className="w-4 h-4 text-[var(--text-secondary)]" strokeWidth={1.75} />
              <span className="hidden sm:inline">Итог дня</span>
            </button>
          </div>
        </header>

        {/* Mobile Week Strip (with prev/next fallback on very narrow screens) */}
        <div className="lg:hidden -mx-1">
          <div className="grid grid-cols-7 gap-0.5">
            {weekDates.map((d) => {
              const { dow, dayNum } = formatShortDay(d);
              const active = d === selectedDate;
              const isRealToday = d === today;
              const hasItems =
                tasks.some((t) => t.date === d && !t.done) ||
                calendarEvents.some((e) => e.date === d);
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => onSelectDate(d)}
                  aria-pressed={active}
                  aria-label={`${dow}, ${dayNum}`}
                  className="min-h-[48px] flex flex-col items-center justify-center gap-1 rounded-[12px] active:bg-[var(--bg-subtle)] transition-colors"
                >
                  <span
                    className={`text-[11.5px] font-medium ${
                      active ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {dow}
                  </span>
                  <span
                    className={`w-[30px] h-[30px] rounded-full flex items-center justify-center text-[15px] tabular-nums ${
                      active
                        ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-semibold'
                        : isRealToday
                        ? 'text-[var(--accent)] font-semibold'
                        : 'text-[var(--text)] font-medium'
                    }`}
                  >
                    {dayNum}
                  </span>
                  <span
                    className={`w-1 h-1 rounded-full ${
                      hasItems
                        ? active
                          ? 'bg-[var(--accent)]'
                          : 'bg-[var(--text-tertiary)]'
                        : 'bg-transparent'
                    }`}
                  />
                </button>
              );
            })}
          </div>
        </div>

        {/* Desktop inline Quick Capture (mobile uses docked bar above bottom tab bar) */}
        <div className="hidden lg:block">
          <QuickCaptureForm
            draft={quickDraft}
            onChangeDraft={onChangeQuickDraft}
            hasCloudConfig={hasCloudConfig}
            defaultDate={selectedDate}
            compact
            inputRef={quickInputRef}
            onQuickAdd={onQuickAdd}
            onAddTaskAtSlot={onAddTaskAtSlot}
            onSubmitCapture={onSubmitCapture}
          />
        </div>

        {/* Calm Overload Guard — preview & explicit confirm (never auto-defers) */}
        {realism.overloadMins >= 30 && realism.overflowTaskIds.length > 0 && (
          <section className="rounded-[14px] bg-[var(--warn-soft)] px-4 py-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 text-[14px] text-[var(--text)]">
                <AlertCircle className="w-4 h-4 text-[var(--warn)] shrink-0" strokeWidth={1.75} />
                <span className="font-medium">
                  {isToday ? 'Сегодня' : dayMonth} запланировано на ~
                  {formatDurationRu(realism.overloadMins)} больше, чем есть времени
                </span>
              </div>
              <button
                type="button"
                onClick={openOverloadReview}
                className="min-h-[38px] px-3 rounded-[9px] bg-[var(--bg-elevated)] text-[var(--text)] text-[13px] font-medium shrink-0"
              >
                {overloadOpen ? 'Скрыть' : 'Выбрать, что перенести'}
              </button>
            </div>

            {overloadOpen && (
              <div className="pt-2 border-t border-[var(--border)] space-y-2">
                <div className="space-y-1">
                  {realism.overflowTaskIds.map((id) => {
                    const t = tasks.find((x) => x.id === id);
                    if (!t) return null;
                    const checked = Boolean(overloadSelected[id]);
                    return (
                      <label
                        key={id}
                        className="flex items-center gap-2.5 min-h-[38px] cursor-pointer text-[14px] text-[var(--text)]"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setOverloadSelected((prev) => ({ ...prev, [id]: e.target.checked }))
                          }
                          className="w-4 h-4 accent-[var(--accent)]"
                        />
                        <span className="flex-1 min-w-0 truncate">{t.title}</span>
                        {t.startTime && (
                          <span className="text-[13px] tabular-nums text-[var(--text-secondary)] shrink-0">
                            {t.startTime}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={selectedOverflowIds.length === 0}
                    onClick={() => {
                      onDeferTaskIds(selectedOverflowIds);
                      setOverloadOpen(false);
                    }}
                    className="min-h-[40px] px-4 rounded-[10px] bg-[var(--primary-bg)] text-[var(--primary-fg)] text-[13.5px] font-medium disabled:opacity-40"
                  >
                    Перенести на завтра ({selectedOverflowIds.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setOverloadOpen(false)}
                    className="min-h-[40px] px-3 rounded-[10px] text-[13.5px] text-[var(--text-secondary)]"
                  >
                    Отмена
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Hero Current Task / Focus Session / Next Event */}
        <div key={selectedDate} className={`space-y-4 sm:space-y-5 ${dateAnimClass}`}>
        <NowBanner
          selectedDate={selectedDate}
          isToday={isToday}
          nowMins={nowMins}
          calendarEvents={calendarEvents}
          tasks={tasks}
          freeWindows={freeSummary.windows}
          focusTimer={focusTimer}
          onToggleTask={onToggleTask}
          onOpenFocusMode={onOpenFocusMode}
          onSelectTask={(id) => onSelectTask(id)}
          onSelectEvent={(ev) => onSelectEvent(ev)}
          onAddInWindow={(fw) => onOpenMobileCapture(fw)}
        />

        {/* Empty Day */}
        {isEmptyDay ? (
          <section className="py-10 px-4 text-center space-y-3">
            <h2 className="text-[20px] font-semibold text-[var(--text)]">Свободный день</h2>
            <p className="text-[15px] text-[var(--text-secondary)] max-w-sm mx-auto">
              Встреч и задач пока нет.
              {freeSummary.totalFreeMins > 0
                ? ` Свободно ${formatDurationRu(freeSummary.totalFreeMins)} (${freeSummary.periodLabel}).`
                : ''}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => onOpenMobileCapture(freeSummary.windows[0])}
                className="min-h-[44px] px-4 rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] text-[14.5px] font-medium inline-flex items-center gap-1.5"
              >
                <Plus className="w-4 h-4" strokeWidth={2} />
                <span>Добавить задачу</span>
              </button>
              <button
                type="button"
                onClick={onOpenInboxTab}
                className="min-h-[44px] px-4 rounded-[10px] bg-[var(--bg-subtle)] text-[var(--text)] text-[14.5px] font-medium"
              >
                Открыть входящие
              </button>
            </div>
          </section>
        ) : (
          /* Unified Timeline ("Ранее" + "Далее" / "Весь день") */
          <section className="space-y-4">
            {/* Earlier unfinished tasks whose interval already passed today */}
            {isToday && earlierOpenTasks.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="text-[17px] font-semibold tracking-tight text-[var(--text)]">
                    Ранее
                  </h2>
                  <span className="text-[13px] tabular-nums text-[var(--text-secondary)]">
                    {formatTasksCountRu(earlierOpenTasks.length)}
                  </span>
                </div>
                <div className="divide-y divide-[var(--border)]">
                  {earlierOpenTasks.map(
                    (sl) => sl.task && renderTaskRow(sl.task, sl.displayStartTime, sl.displayEndTime)
                  )}
                </div>
              </div>
            )}

            <div className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex items-baseline gap-2.5 flex-wrap">
                <h2 className="text-[17px] font-semibold tracking-tight text-[var(--text)]">
                  {showAllDay ? 'Весь день' : 'Далее'}
                </h2>
                <span className="text-[13.5px] tabular-nums text-[var(--text-secondary)]">
                  {freeSummary.totalFreeMins > 0
                    ? `Свободно ${formatDurationRu(freeSummary.totalFreeMins)} · ${freeSummary.periodLabel}`
                    : 'Свободных окон нет'}
                </span>
              </div>
              <span className="text-[13px] tabular-nums text-[var(--text-secondary)]">
                Выполнено задач: {doneTasks.length} из {dayTasks.length}
              </span>
            </div>

            <div className="divide-y divide-[var(--border)]">
              {visibleTimeline.map((row) => {
                if (row.kind === 'now') {
                  return (
                    <div
                      key="now-hairline"
                      className="grid items-center gap-3 py-1.5 border-none"
                      style={{ gridTemplateColumns: '48px minmax(0, 1fr)' }}
                      aria-label={`Текущее время ${row.label}`}
                    >
                      <span className="text-right text-[12.5px] font-semibold tabular-nums text-[var(--accent)]">
                        {row.label}
                      </span>
                      <div className="flex items-center">
                        <span className="w-[7px] h-[7px] rounded-full bg-[var(--accent)] shrink-0" />
                        <span className="flex-1 h-px bg-[var(--accent)]/40" />
                      </div>
                    </div>
                  );
                }

                if (row.kind === 'event') {
                  const ev = row.event;
                  const readOnly = ev.source !== 'manual';
                  const evDur = computeDurationMinutes(ev.startTime, ev.endTime);
                  const isSelected = selectedEventId === ev.id;
                  return (
                    <div
                      key={ev.id}
                      className={`grid items-center gap-3 min-h-[54px] py-2 px-1 -mx-1 rounded-[10px] transition-colors ${
                        isSelected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-subtle)]/60'
                      }`}
                      style={{ gridTemplateColumns: '48px 26px minmax(0, 1fr) auto' }}
                    >
                      <div className="text-right text-[13px] leading-[17px] tabular-nums text-[var(--text-secondary)]">
                        <div>{ev.startTime}</div>
                        <div className="text-[12px] text-[var(--text-tertiary)]">{ev.endTime}</div>
                      </div>
                      <div className="flex items-center justify-center">
                        <span className="w-2.5 h-2.5 rounded-[3px] bg-[var(--accent)]" />
                      </div>
                      <button
                        type="button"
                        onClick={(e) => onSelectEvent(ev, e.currentTarget)}
                        className="min-w-0 text-left py-0.5"
                      >
                        <div className="text-[15.5px] sm:text-[15px] font-medium text-[var(--text)] truncate">
                          {ev.title}
                        </div>
                        <div className="text-[13px] text-[var(--text-secondary)] flex items-center gap-1.5 flex-wrap">
                          <span>{ev.source === 'gcal' ? 'Google' : ev.source === 'icloud' ? 'iCloud' : 'План'}</span>
                          {evDur && <span className="tabular-nums">· {formatDurationRu(evDur)}</span>}
                          {ev.location && (
                            <span className="inline-flex items-center gap-0.5 truncate">
                              · <MapPin className="w-3 h-3 shrink-0" strokeWidth={1.75} />
                              {ev.location}
                            </span>
                          )}
                        </div>
                      </button>
                      {readOnly ? (
                        <span
                          className="pr-2 text-[var(--text-tertiary)]"
                          title="Внешнее событие (только чтение)"
                          aria-label="Только чтение"
                        >
                          <Lock className="w-4 h-4" strokeWidth={1.75} />
                        </span>
                      ) : (
                        <span className="w-6" />
                      )}
                    </div>
                  );
                }

                if (row.kind === 'free') {
                  const fw = row.window;
                  return (
                    <div
                      key={`fw-${fw.startTime}-${fw.endTime}`}
                      className="grid items-center gap-3 min-h-[46px] py-1.5 px-1 -mx-1"
                      style={{ gridTemplateColumns: '48px 26px minmax(0, 1fr) auto' }}
                    >
                      <div className="text-right text-[13px] tabular-nums text-[var(--text-tertiary)]">
                        {fw.startTime}
                      </div>
                      <div className="flex items-center justify-center">
                        <span className="h-4 border-l-2 border-dotted border-[var(--ctrl-border)]" />
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenMobileCapture(fw)}
                        className="min-w-0 text-left text-[14px] text-[var(--text-secondary)] hover:text-[var(--text)] transition-colors"
                      >
                        Свободно {formatDurationRu(fw.durationMins)}{' '}
                        <span className="text-[13px] tabular-nums text-[var(--text-tertiary)] hidden sm:inline">
                          ({fw.startTime}–{fw.endTime})
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenMobileCapture(fw)}
                        aria-label={`Добавить задачу в свободное окно ${fw.startTime}–${fw.endTime}`}
                        className="min-h-[38px] min-w-[38px] px-2.5 rounded-[9px] text-[13px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] inline-flex items-center justify-center gap-1 transition-colors"
                      >
                        <Plus className="w-4 h-4" strokeWidth={1.75} />
                        <span className="hidden sm:inline">Добавить</span>
                      </button>
                    </div>
                  );
                }

                return row.task ? renderTaskRow(row.task) : null;
              })}
            </div>
            </div>

            {/* Expand "Весь день" / "Выполнено" */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1">
              {(hiddenRestCount > 0 || hiddenPastOrActiveCount > 0 || showAllDay) && (
                <button
                  type="button"
                  onClick={() => setShowAllDay((v) => !v)}
                  className="min-h-[40px] text-[13.5px] font-medium text-[var(--accent)] inline-flex items-center gap-1"
                >
                  <span>
                    {showAllDay
                      ? 'Свернуть'
                      : `Весь день (ещё ${hiddenRestCount + hiddenPastOrActiveCount})`}
                  </span>
                  {showAllDay ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </button>
              )}

              {doneTasks.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowDone((v) => !v)}
                  className="min-h-[40px] text-[13.5px] font-medium text-[var(--text-secondary)] inline-flex items-center gap-1"
                >
                  <span>Выполненные ({doneTasks.length})</span>
                  {showDone ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => onOpenScheduleTab(selectedDate)}
                className="min-h-[40px] text-[13.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text)] ml-auto"
              >
                Открыть в расписании
              </button>
            </div>

            {showDone && doneTasks.length > 0 && (
              <div className="divide-y divide-[var(--border)] opacity-60 pt-1">
                {doneTasks.map((t) => (
                  <div
                    key={t.id}
                    className="grid items-center gap-3 min-h-[46px] py-1"
                    style={{ gridTemplateColumns: '48px 34px minmax(0, 1fr)' }}
                  >
                    <span className="text-right text-[13px] tabular-nums text-[var(--text-tertiary)]">
                      {t.startTime || '—'}
                    </span>
                    <button
                      type="button"
                      onClick={() => onToggleTask(t.id)}
                      aria-label={`Вернуть задачу «${t.title}»`}
                      className="min-h-[44px] flex items-center justify-center"
                    >
                      <span className="w-[22px] h-[22px] rounded-full bg-[var(--ok)] text-white flex items-center justify-center">
                        <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectTask(t.id)}
                      className="text-left text-[15px] line-through text-[var(--text-secondary)] truncate"
                    >
                      {t.title}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* MOBILE secondary sections (stay in DOM even on 375x667!) */}
        <div className="xl:hidden space-y-5 pt-2 border-t border-[var(--border)]">
          {/* Главное сегодня */}
          {starredDay.length > 0 && (
            <section className="space-y-1.5">
              <div className="flex items-baseline justify-between">
                <h2 className="text-[17px] font-semibold text-[var(--text)]">Главное сегодня</h2>
                <span className="text-[13.5px] tabular-nums text-[var(--text-secondary)]">
                  {starredDoneCount} из {starredDay.length}
                </span>
              </div>
              <div className="divide-y divide-[var(--border)]">
                {starredNotInHero.map((t) => (
                  <div key={t.id} className="flex items-center gap-2 min-h-[46px]">
                    <button
                      type="button"
                      onClick={() => onToggleTask(t.id)}
                      aria-label={t.done ? `Вернуть «${t.title}»` : `Выполнить «${t.title}»`}
                      className="min-h-[44px] min-w-[40px] -ml-2 flex items-center justify-center"
                    >
                      <span
                        className={`w-[22px] h-[22px] rounded-full border-[1.5px] flex items-center justify-center ${
                          t.done
                            ? 'bg-[var(--ok)] border-[var(--ok)] text-white'
                            : 'border-[var(--ctrl-border)]'
                        }`}
                      >
                        {t.done && <Check className="w-3.5 h-3.5" strokeWidth={2.5} />}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectTask(t.id)}
                      className={`flex-1 min-w-0 text-left text-[15.5px] ${
                        t.done ? 'line-through text-[var(--text-tertiary)]' : 'text-[var(--text)] font-medium'
                      } truncate`}
                    >
                      {t.title}
                    </button>
                    {t.startTime && (
                      <span className="text-[13px] tabular-nums text-[var(--text-secondary)] shrink-0">
                        {t.startTime}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Collapsible Habits */}
          <section className="border-t border-[var(--border)]">
            <button
              type="button"
              onClick={() => setHabitsExpandedMob((v) => !v)}
              aria-expanded={habitsExpandedMob}
              className="w-full min-h-[48px] flex items-center justify-between text-[16px] font-medium text-[var(--text)]"
            >
              <span>Привычки</span>
              <span className="flex items-center gap-1.5 text-[14px] tabular-nums text-[var(--text-secondary)]">
                {todayHabitDoneCount}/{visibleHabits.length}
                <ChevronRight
                  className={`w-4 h-4 transition-transform ${habitsExpandedMob ? 'rotate-90' : ''}`}
                  strokeWidth={1.75}
                />
              </span>
            </button>
            {habitsExpandedMob && (
              <div className="pb-3 pt-1">
                <HabitsMatrix
                  habits={habits}
                  habitLogs={habitLogs}
                  anchorDate={selectedDate}
                  onToggleHabit={onToggleHabit}
                  onOpenSettings={onOpenHabitSettings}
                />
              </div>
            )}
          </section>

          {/* Collapsible Overdue */}
          {overdueTasks.length > 0 && (
            <section className="border-t border-[var(--border)]">
              <button
                type="button"
                onClick={() => setOverdueExpandedMob((v) => !v)}
                aria-expanded={overdueExpandedMob}
                className="w-full min-h-[48px] flex items-center justify-between text-[16px] font-medium text-[var(--terra)]"
              >
                <span>Просроченные</span>
                <span className="flex items-center gap-1.5 text-[14px] tabular-nums">
                  {overdueTasks.length}
                  <ChevronRight
                    className={`w-4 h-4 transition-transform ${overdueExpandedMob ? 'rotate-90' : ''}`}
                    strokeWidth={1.75}
                  />
                </span>
              </button>
              {overdueExpandedMob && (
                <div className="divide-y divide-[var(--border)] pb-2">
                  {overdueTasks.map((t) => (
                    <div key={t.id} className="flex items-center justify-between gap-2 py-2 min-h-[48px]">
                      <button
                        type="button"
                        onClick={() => onSelectTask(t.id)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="text-[15px] font-medium text-[var(--text)] truncate">{t.title}</div>
                        <div className="text-[12.5px] tabular-nums text-[var(--terra)]">{t.date}</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onMoveTaskToToday(t.id)}
                        className="min-h-[38px] px-3 rounded-[9px] bg-[var(--accent-soft)] text-[var(--accent)] text-[13px] font-medium shrink-0"
                      >
                        Сегодня
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
        </div>
      </div>

      {/* DESKTOP RIGHT PANEL (>= 1280px): Summary OR Editor OR Data Status */}
      <aside
        aria-label="Контекст и детали"
        className={`hidden xl:flex xl:flex-col xl:h-full xl:min-h-0 xl:overflow-y-auto border-l border-[var(--border)] px-6 py-6 transition-colors ${
          desktopRightPanel ? 'bg-[var(--bg-elevated)] animate-panel-in' : 'bg-[var(--bg)]'
        }`}
      >
        {desktopRightPanel ? (
          desktopRightPanel
        ) : (
          <div className="space-y-6">
            {/* Главное сегодня */}
            <section className="space-y-2">
              <div className="flex items-baseline justify-between">
                <h2 className="text-[17px] font-semibold tracking-tight text-[var(--text)]">
                  Главное сегодня
                </h2>
                <span className="text-[13.5px] tabular-nums text-[var(--text-secondary)]">
                  {starredDoneCount} из {starredDay.length}
                </span>
              </div>
              {starredDay.length === 0 ? (
                <p className="text-[14px] text-[var(--text-secondary)]">
                  Отметьте до 3 задач звёздочкой, чтобы держать фокус дня здесь.
                </p>
              ) : (
                <div className="space-y-0.5">
                  {starredDay.slice(0, 3).map((t) => (
                    <div
                      key={t.id}
                      className="flex items-center gap-2 min-h-[38px] rounded-[8px] -mx-1 px-1 hover:bg-[var(--bg-subtle)]/70"
                    >
                      <button
                        type="button"
                        onClick={() => onToggleTask(t.id)}
                        aria-label={t.done ? `Вернуть «${t.title}»` : `Выполнить «${t.title}»`}
                        className="min-h-[36px] min-w-[30px] flex items-center justify-center shrink-0"
                      >
                        <span
                          className={`w-[20px] h-[20px] rounded-full border-[1.5px] flex items-center justify-center transition-colors ${
                            t.done
                              ? 'bg-[var(--ok)] border-[var(--ok)] text-white animate-check-pop'
                              : 'border-[var(--ctrl-border)]'
                          }`}
                        >
                          {t.done && <Check className="w-3 h-3" strokeWidth={2.5} />}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectTask(t.id)}
                        className={`flex-1 min-w-0 text-left text-[14.5px] truncate ${
                          t.done
                            ? 'line-through text-[var(--text-tertiary)]'
                            : 'text-[var(--text)] font-medium'
                        }`}
                      >
                        {t.title}
                      </button>
                    </div>
                  ))}
                  {starredDay.length > 3 && (
                    <p className="text-[12.5px] text-[var(--text-tertiary)] pl-8">
                      И ещё {starredDay.length - 3} в ленте
                    </p>
                  )}
                </div>
              )}
            </section>

            {/* Привычки — Weekly Matrix */}
            <div className="pt-5 border-t border-[var(--border)]">
              <HabitsMatrix
                habits={habits}
                habitLogs={habitLogs}
                anchorDate={selectedDate}
                onToggleHabit={onToggleHabit}
                onOpenSettings={onOpenHabitSettings}
              />
            </div>

            {/* Ближайшие дедлайны */}
            <section className="pt-5 border-t border-[var(--border)] space-y-2">
              <div className="flex items-baseline justify-between">
                <h2 className="text-[17px] font-semibold tracking-tight text-[var(--text)]">
                  Ближайшие дедлайны
                </h2>
                <button
                  type="button"
                  onClick={onOpenDeadlinesTab}
                  className="text-[13.5px] font-medium text-[var(--accent)] hover:underline"
                >
                  Все
                </button>
              </div>
              {nearestDeadlines.length === 0 ? (
                <p className="text-[14px] text-[var(--text-secondary)]">Активных сдач нет</p>
              ) : (
                <div className="space-y-1">
                  {nearestDeadlines.map((dl) => {
                    const diff = daysUntil(today, dl.dueDate);
                    const badge =
                      diff < 0 ? 'проср.' : diff === 0 ? 'сегодня' : diff === 1 ? 'завтра' : `${diff} дн.`;
                    return (
                      <button
                        key={dl.id}
                        type="button"
                        onClick={onOpenDeadlinesTab}
                        className="w-full flex items-center justify-between gap-2 py-2 px-1 -mx-1 rounded-[8px] text-left hover:bg-[var(--bg-subtle)]/70 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="text-[14.5px] font-medium text-[var(--text)] truncate">
                            {dl.title}
                          </div>
                          <div className="text-[12.5px] tabular-nums text-[var(--text-secondary)]">
                            {dl.dueDate}
                            {dl.subtasks.length > 0
                              ? ` · ${dl.subtasks.filter((s) => s.done).length} из ${dl.subtasks.length}`
                              : ''}
                          </div>
                        </div>
                        <span
                          className={`text-[13px] font-semibold tabular-nums shrink-0 ${
                            diff <= 3 ? 'text-[var(--terra)]' : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          {badge}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Просроченные */}
            {overdueTasks.length > 0 && (
              <section className="pt-5 border-t border-[var(--border)] space-y-2">
                <h2 className="text-[17px] font-semibold tracking-tight text-[var(--terra)]">
                  Просроченные · {overdueTasks.length}
                </h2>
                <div className="space-y-1">
                  {overdueTasks.map((t) => (
                    <div
                      key={t.id}
                      className="flex items-center justify-between gap-2 min-h-[38px]"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectTask(t.id)}
                        className="min-w-0 flex-1 text-left text-[14px] text-[var(--text)] truncate hover:underline"
                      >
                        {t.title}
                      </button>
                      <button
                        type="button"
                        onClick={() => onMoveTaskToToday(t.id)}
                        className="min-h-[30px] px-2.5 rounded-[8px] bg-[var(--accent-soft)] text-[var(--accent)] text-[12.5px] font-medium shrink-0"
                      >
                        Сегодня
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </aside>
    </div>
  );
};
