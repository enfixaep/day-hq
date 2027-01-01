import React, { useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Lock,
  MapPin,
  MoreHorizontal,
  Plus,
} from 'lucide-react';
import { CalendarSource, LessonBlock, ScheduledTask, TaskTag } from '../types';
import {
  addDaysISO,
  computeFreeWindowsForDay,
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
  computeDurationMinutes,
  computeOverlapColumns,
  getWeekDatesStartingMonday,
} from '../lib/viewHelpers';
import { BottomSheet } from './BottomSheet';
import { SegmentedControl } from './SegmentedControl';
import { useHorizontalSwipe } from '../hooks/useHorizontalSwipe';

const TAGS: TaskTag[] = ['Учёба', 'Быт', 'Зал', 'Личное'];
const GRID_START_HOUR = 8;
const GRID_END_HOUR = 23;
const PX_PER_HOUR = 52;

const SOURCE_BADGE: Record<CalendarSource, string> = {
  icloud: 'iCloud',
  gcal: 'Google',
  manual: 'План',
};

interface ScheduleViewProps {
  selectedDate: string;
  onSelectDate: (iso: string) => void;
  calendarEvents: LessonBlock[];
  tasks: ScheduledTask[];
  nowMins: number;
  onSelectTask: (taskId: string, triggerEl?: HTMLElement | null) => void;
  onSelectEvent: (event: LessonBlock, triggerEl?: HTMLElement | null) => void;
  onToggleTask: (taskId: string) => void;
  onUpdateTask: (taskId: string, patch: Partial<ScheduledTask>) => void;
  onAddTaskAtSlot: (payload: {
    title: string;
    tag: TaskTag;
    date: string;
    startTime: string;
    endTime: string;
  }) => void;
  onAddCustomEvent: (payload: {
    title: string;
    location?: string;
    date: string;
    startTime: string;
    endTime: string;
  }) => void;
  onDeleteCustomEvent: (eventId: string) => void;
}

type DayRow =
  | { kind: 'calendar'; sortMins: number; event: LessonBlock }
  | { kind: 'task'; sortMins: number; task: ScheduledTask }
  | { kind: 'free'; sortMins: number; window: FreeWindow }
  | { kind: 'now'; sortMins: number; label: string };

interface DragPreview {
  taskId: string;
  mode: 'move' | 'resize';
  originY: number;
  origDate: string;
  origStartMins: number;
  origDurMins: number;
  previewStartMins: number;
  previewDurMins: number;
  valid: boolean;
}

function snap15(mins: number): number {
  return Math.round(mins / 15) * 15;
}

export const ScheduleView: React.FC<ScheduleViewProps> = ({
  selectedDate,
  onSelectDate,
  calendarEvents,
  tasks,
  nowMins,
  onSelectTask,
  onSelectEvent,
  onToggleTask,
  onUpdateTask,
  onAddTaskAtSlot,
  onAddCustomEvent,
  onDeleteCustomEvent,
}) => {
  const today = todayISO();
  const [viewMode, setViewMode] = useState<'day' | 'week'>('day');
  const [showFreeWindows, setShowFreeWindows] = useState(true);
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null);
  const [menuTaskId, setMenuTaskId] = useState<string | null>(null);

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
    enabled: viewMode === 'day',
  });

  // Add fixed calendar event sheet
  const [eventSheetOpen, setEventSheetOpen] = useState(false);
  const [evTitle, setEvTitle] = useState('');
  const [evLoc, setEvLoc] = useState('');
  const [evStart, setEvStart] = useState('14:00');
  const [evEnd, setEvEnd] = useState('15:30');
  const [evTimeError, setEvTimeError] = useState<string | null>(null);

  // Add task into free window sheet
  const [slotSheetOpen, setSlotSheetOpen] = useState(false);
  const [slotDate, setSlotDate] = useState(selectedDate);
  const [slotTitle, setSlotTitle] = useState('');
  const [slotTag, setSlotTag] = useState<TaskTag>('Учёба');
  const [slotStart, setSlotStart] = useState('14:00');
  const [slotEnd, setSlotEnd] = useState('15:00');
  const [slotTimeError, setSlotTimeError] = useState<string | null>(null);

  const weekDates = useMemo(() => getWeekDatesStartingMonday(selectedDate), [selectedDate]);
  const { weekday, dayMonth } = formatRussianHeaderDate(selectedDate);
  const isToday = selectedDate === today;

  const nowDateObj = useMemo(() => {
    const d = parseLocalISO(today);
    d.setHours(Math.floor(nowMins / 60), nowMins % 60, 0, 0);
    return d;
  }, [today, nowMins]);

  const prevDate = useMemo(() => addDaysISO(selectedDate, -1), [selectedDate]);
  const dayCalendar = useMemo(
    () =>
      calendarEvents.filter((e) => {
        if (e.date === selectedDate) return true;
        if (e.date === prevDate && !e.isContinuation && e.endTime !== '24:00') {
          const s = timeToMinutes(e.startTime);
          const en = timeToMinutes(e.endTime);
          return s !== null && en !== null && en < s && en > 0;
        }
        return false;
      }),
    [calendarEvents, selectedDate, prevDate]
  );

  const dayTasks = useMemo(
    () =>
      tasks.filter((t) => {
        if (t.date === selectedDate) return true;
        if (t.date === prevDate && !t.done && t.startTime && t.endTime) {
          const s = timeToMinutes(t.startTime);
          const en = timeToMinutes(t.endTime);
          return s !== null && en !== null && en < s && en > 0;
        }
        return false;
      }),
    [tasks, selectedDate, prevDate]
  );

  const freeWindows = useMemo(
    () => computeFreeWindowsForDay(selectedDate, dayCalendar, dayTasks, 30, nowDateObj),
    [selectedDate, dayCalendar, dayTasks, nowDateObj]
  );

  const stats = useMemo(() => {
    let calMins = 0;
    for (const c of dayCalendar) {
      calMins += computeDurationMinutes(c.startTime, c.endTime) ?? 60;
    }
    let taskMins = 0;
    for (const t of dayTasks) {
      if (t.done) continue;
      taskMins += computeDurationMinutes(t.startTime, t.endTime) ?? 45;
    }
    const freeMins = freeWindows.reduce((acc, w) => acc + w.durationMins, 0);
    return { calMins, taskMins, freeMins };
  }, [dayCalendar, dayTasks, freeWindows]);

  const rows = useMemo<DayRow[]>(() => {
    const list: DayRow[] = [];
    for (const ev of dayCalendar) {
      list.push({
        kind: 'calendar',
        sortMins: timeToMinutes(ev.startTime) ?? 540,
        event: ev,
      });
    }
    for (const t of dayTasks) {
      list.push({
        kind: 'task',
        sortMins: timeToMinutes(t.startTime) ?? 1200,
        task: t,
      });
    }
    if (showFreeWindows) {
      for (const fw of freeWindows) {
        list.push({
          kind: 'free',
          sortMins: (timeToMinutes(fw.startTime) ?? 540) + 0.5,
          window: fw,
        });
      }
    }
    if (isToday && nowMins >= 6 * 60 && nowMins <= 23 * 60 + 50) {
      list.push({ kind: 'now', sortMins: nowMins + 0.1, label: minutesToTime(nowMins) });
    }
    list.sort((a, b) => a.sortMins - b.sortMins);
    return list;
  }, [dayCalendar, dayTasks, freeWindows, showFreeWindows, isToday, nowMins]);

  const openSlotBuilder = (dateIso: string, win: FreeWindow) => {
    const sMins = timeToMinutes(win.startTime) ?? 840;
    const wEnd = timeToMinutes(win.endTime) ?? sMins + 60;
    setSlotDate(dateIso);
    setSlotStart(win.startTime);
    setSlotEnd(minutesToTime(Math.min(wEnd, sMins + 60)));
    setSlotTitle('');
    setSlotTimeError(null);
    setSlotSheetOpen(true);
  };

  const handleCreateEvent = (e: React.FormEvent) => {
    e.preventDefault();
    if (!evTitle.trim()) return;
    const dur = computeDurationMinutes(evStart, evEnd);
    if (dur === null || dur < 5) {
      setEvTimeError('Время окончания должно быть позже начала');
      return;
    }
    setEvTimeError(null);
    onAddCustomEvent({
      title: evTitle,
      location: evLoc,
      date: selectedDate,
      startTime: evStart,
      endTime: evEnd,
    });
    setEvTitle('');
    setEvLoc('');
    setEventSheetOpen(false);
  };

  const handleCreateSlotTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!slotTitle.trim()) return;
    const dur = computeDurationMinutes(slotStart, slotEnd);
    if (dur === null || dur < 5) {
      setSlotTimeError('Время окончания должно быть позже начала');
      return;
    }
    setSlotTimeError(null);
    onAddTaskAtSlot({
      title: slotTitle,
      tag: slotTag,
      date: slotDate,
      startTime: slotStart,
      endTime: slotEnd,
    });
    setSlotTitle('');
    setSlotSheetOpen(false);
  };

  // Safe pointer drag / resize for editable tasks in PC week view (preview-only until pointerup)
  const startPointerEdit = (
    e: React.PointerEvent,
    task: ScheduledTask,
    mode: 'move' | 'resize'
  ) => {
    if (e.button !== 0 || e.pointerType === 'touch') return;
    const s = timeToMinutes(task.startTime);
    const en = timeToMinutes(task.endTime);
    if (s === null || en === null || en <= s) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const origDur = en - s;
    setDragPreview({
      taskId: task.id,
      mode,
      originY: e.clientY,
      origDate: task.date,
      origStartMins: s,
      origDurMins: origDur,
      previewStartMins: s,
      previewDurMins: origDur,
      valid: true,
    });
  };

  const onPointerMoveGrid = (e: React.PointerEvent) => {
    if (!dragPreview) return;
    const deltaMins = snap15(((e.clientY - dragPreview.originY) / PX_PER_HOUR) * 60);
    if (dragPreview.mode === 'move') {
      const nextStart = dragPreview.origStartMins + deltaMins;
      const valid = nextStart >= 0 && nextStart + dragPreview.origDurMins <= 24 * 60 - 1;
      setDragPreview({
        ...dragPreview,
        previewStartMins: Math.max(0, Math.min(23 * 60 + 45, nextStart)),
        valid,
      });
    } else {
      const nextDur = dragPreview.origDurMins + deltaMins;
      const valid = nextDur >= 15 && dragPreview.origStartMins + nextDur <= 24 * 60 - 1;
      setDragPreview({
        ...dragPreview,
        previewDurMins: Math.max(15, Math.min(12 * 60, nextDur)),
        valid,
      });
    }
  };

  const finishPointerEdit = () => {
    if (!dragPreview) return;
    const dp = dragPreview;
    setDragPreview(null);
    if (!dp.valid) return;
    const changed =
      dp.previewStartMins !== dp.origStartMins || dp.previewDurMins !== dp.origDurMins;
    if (!changed) return;
    onUpdateTask(dp.taskId, {
      startTime: minutesToTime(dp.previewStartMins),
      endTime: minutesToTime(dp.previewStartMins + dp.previewDurMins),
    });
  };

  const cancelPointerEdit = () => setDragPreview(null);

  const shiftTaskBy = (task: ScheduledTask, deltaMins: number) => {
    const s = timeToMinutes(task.startTime);
    const en = timeToMinutes(task.endTime);
    if (s === null || en === null || en <= s) return;
    const dur = en - s;
    const ns = s + deltaMins;
    if (ns < 0 || ns + dur > 1439) return;
    onUpdateTask(task.id, {
      startTime: minutesToTime(ns),
      endTime: minutesToTime(ns + dur),
    });
  };

  const weekRangeLabel = `${formatRussianHeaderDate(weekDates[0]).dayMonth} — ${formatRussianHeaderDate(weekDates[6]).dayMonth}`;
  const hoursArr = Array.from(
    { length: GRID_END_HOUR - GRID_START_HOUR + 1 },
    (_, i) => GRID_START_HOUR + i
  );

  return (
    <div
      className="px-4 sm:px-6 xl:px-9 pt-4 sm:pt-6 pb-32 xl:pb-10 space-y-5 max-w-6xl mx-auto w-full"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && dragPreview) {
          e.preventDefault();
          cancelPointerEdit();
        }
      }}
    >
      {/* Header */}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] sm:text-[31px] leading-tight font-semibold tracking-[-0.025em] text-[var(--text)]">
            Расписание
          </h1>
          <p className="text-[14px] sm:text-[15px] text-[var(--text-secondary)] mt-0.5">
            {viewMode === 'week' ? weekRangeLabel : `${weekday}, ${dayMonth}`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            ariaLabel="Режим расписания"
            size="sm"
            value={viewMode}
            onChange={setViewMode}
            options={[
              { value: 'day', label: 'День' },
              { value: 'week', label: 'Неделя' },
            ]}
            className="hidden md:inline-grid"
          />

          <div className="inline-flex items-center gap-0.5">
            <button
              type="button"
              aria-label={viewMode === 'week' ? 'Предыдущая неделя' : 'Предыдущий день'}
              onClick={() => onSelectDate(addDaysISO(selectedDate, viewMode === 'week' ? -7 : -1))}
              className="min-h-[44px] sm:min-h-[38px] min-w-[40px] sm:min-w-[38px] rounded-[10px] flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            >
              <ChevronLeft className="w-4 h-4" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              onClick={() => onSelectDate(today)}
              className={`min-h-[44px] sm:min-h-[38px] px-3 rounded-[10px] text-[13.5px] font-medium transition-colors ${
                isToday
                  ? 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                  : 'bg-[var(--accent-soft)] text-[var(--accent)]'
              }`}
            >
              Сегодня
            </button>
            <button
              type="button"
              aria-label={viewMode === 'week' ? 'Следующая неделя' : 'Следующий день'}
              onClick={() => onSelectDate(addDaysISO(selectedDate, viewMode === 'week' ? 7 : 1))}
              className="min-h-[44px] sm:min-h-[38px] min-w-[40px] sm:min-w-[38px] rounded-[10px] flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            >
              <ChevronRight className="w-4 h-4" strokeWidth={1.75} />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setEventSheetOpen(true)}
            className="min-h-[44px] sm:min-h-[38px] px-3.5 rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] text-[14px] font-medium inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" strokeWidth={2} />
            <span>Встреча</span>
          </button>
        </div>
      </header>

      {/* Week Strip (shown in Day mode) */}
      {viewMode === 'day' && (
        <div className="grid grid-cols-7 gap-0.5 -mx-1">
          {weekDates.map((d) => {
            const { dow, dayNum } = formatShortDay(d);
            const active = d === selectedDate;
            const hasCal = calendarEvents.some((e) => e.date === d);
            const hasT = tasks.some((t) => t.date === d && !t.done);
            return (
              <button
                key={d}
                type="button"
                onClick={() => onSelectDate(d)}
                aria-pressed={active}
                className="min-h-[52px] rounded-[12px] flex flex-col items-center justify-center gap-1 hover:bg-[var(--bg-subtle)] transition-colors"
              >
                <span
                  className={`text-[12px] font-medium ${
                    active ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {dow}
                </span>
                <span
                  className={`w-[30px] h-[30px] rounded-full flex items-center justify-center text-[15px] tabular-nums ${
                    active
                      ? 'bg-[var(--accent)] text-[var(--accent-ink)] font-semibold'
                      : d === today
                      ? 'text-[var(--accent)] font-semibold'
                      : 'text-[var(--text)] font-medium'
                  }`}
                >
                  {dayNum}
                </span>
                <span className="flex items-center gap-1 h-1.5">
                  {hasCal && <span className="w-1 h-1 rounded-full bg-[var(--accent)]" />}
                  {hasT && <span className="w-1 h-1 rounded-full bg-[var(--text-tertiary)]" />}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* WEEK VIEW (Desktop / Tablet) */}
      {viewMode === 'week' ? (
        <section className="hidden md:block overflow-x-auto pb-4">
          <div
            className="grid min-w-[760px] border-t border-[var(--border)] select-none"
            style={{ gridTemplateColumns: '52px repeat(7, minmax(0, 1fr))' }}
            onPointerMove={onPointerMoveGrid}
            onPointerUp={finishPointerEdit}
            onPointerCancel={cancelPointerEdit}
          >
            <div className="h-[58px] border-b border-[var(--border)]" />
            {weekDates.map((d) => {
              const { dow, dayNum } = formatShortDay(d);
              const isRealToday = d === today;
              const isSelected = d === selectedDate;
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => onSelectDate(d)}
                  className={`h-[58px] border-b border-l border-[var(--border)] flex flex-col items-center justify-center gap-1 hover:bg-[var(--bg-subtle)]/50 transition-colors ${
                    isSelected ? 'bg-[var(--accent-soft)]/50' : ''
                  }`}
                >
                  <span className="text-[12px] font-medium text-[var(--text-secondary)]">{dow}</span>
                  <span
                    className={`w-[26px] h-[26px] rounded-full flex items-center justify-center text-[13.5px] font-semibold tabular-nums ${
                      isRealToday ? 'bg-[var(--accent)] text-[var(--accent-ink)]' : 'text-[var(--text)]'
                    }`}
                  >
                    {dayNum}
                  </span>
                </button>
              );
            })}

            {/* Time Gutter */}
            <div className="relative" style={{ height: `${hoursArr.length * PX_PER_HOUR}px` }}>
              {hoursArr.map((h) => (
                <div
                  key={h}
                  className="text-right pr-2 text-[12px] tabular-nums text-[var(--text-tertiary)]"
                  style={{ height: `${PX_PER_HOUR}px` }}
                >
                  {`${String(h).padStart(2, '0')}:00`}
                </div>
              ))}
            </div>

            {/* 7 Day Columns */}
            {weekDates.map((d) => {
              const colCal = calendarEvents.filter((e) => e.date === d);
              const colTasks = tasks.filter((t) => t.date === d && t.startTime);
              const timedItems = [
                ...colCal.map((e) => {
                  const s = timeToMinutes(e.startTime) ?? 540;
                  const en = timeToMinutes(e.endTime) ?? s + 60;
                  return { id: `ev:${e.id}`, startMins: s, endMins: en < s ? 1440 : en };
                }),
                ...colTasks.map((t) => {
                  const s = timeToMinutes(t.startTime) ?? 540;
                  const en = timeToMinutes(t.endTime) ?? s + 60;
                  return { id: `tk:${t.id}`, startMins: s, endMins: en < s ? 1440 : en };
                }),
              ];
              const placements = computeOverlapColumns(timedItems);
              const isRealToday = d === today;
              const colFree = computeFreeWindowsForDay(d, calendarEvents, tasks, 60, nowDateObj).slice(0, 2);

              return (
                <div
                  key={d}
                  className="relative border-l border-[var(--border)]"
                  style={{
                    height: `${hoursArr.length * PX_PER_HOUR}px`,
                    backgroundImage: `repeating-linear-gradient(to bottom, transparent 0px, transparent ${
                      PX_PER_HOUR - 1
                    }px, var(--border) ${PX_PER_HOUR - 1}px, var(--border) ${PX_PER_HOUR}px)`,
                  }}
                >
                  {/* Current-time line ONLY on today */}
                  {isRealToday && nowMins >= GRID_START_HOUR * 60 && nowMins <= GRID_END_HOUR * 60 && (
                    <div
                      className="absolute inset-x-0 h-[1.5px] bg-[var(--terra)] z-20 pointer-events-none"
                      style={{ top: `${((nowMins - GRID_START_HOUR * 60) / 60) * PX_PER_HOUR}px` }}
                    >
                      <span className="absolute -left-1 -top-[3px] w-2 h-2 rounded-full bg-[var(--terra)]" />
                    </div>
                  )}

                  {/* Free window markers */}
                  {showFreeWindows &&
                    colFree.map((fw) => {
                      const s = timeToMinutes(fw.startTime) ?? 540;
                      const e = timeToMinutes(fw.endTime) ?? s + 60;
                      const top = Math.max(0, ((s - GRID_START_HOUR * 60) / 60) * PX_PER_HOUR);
                      const height = Math.max(26, ((e - s) / 60) * PX_PER_HOUR);
                      return (
                        <button
                          key={`fw-${d}-${fw.startTime}`}
                          type="button"
                          onClick={() => openSlotBuilder(d, fw)}
                          className="absolute left-1 right-1 rounded-[8px] border border-dashed border-[var(--border-strong)] text-[11.5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)]/70 flex items-center justify-center transition-colors"
                          style={{ top: `${top + 2}px`, height: `${height - 4}px` }}
                        >
                          + {formatDurationRu(fw.durationMins)}
                        </button>
                      );
                    })}

                  {/* Calendar events */}
                  {colCal.map((ev) => {
                    const p = placements[`ev:${ev.id}`] || { colIndex: 0, colCount: 1 };
                    const s = timeToMinutes(ev.startTime) ?? 540;
                    const en = timeToMinutes(ev.endTime) ?? s + 60;
                    const effEnd = en < s ? 1440 : en;
                    const top = ((s - GRID_START_HOUR * 60) / 60) * PX_PER_HOUR;
                    const height = Math.max(28, ((effEnd - s) / 60) * PX_PER_HOUR);
                    const widthPct = 100 / p.colCount;
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={(e) => onSelectEvent(ev, e.currentTarget)}
                        className="absolute rounded-[8px] bg-[var(--bg-subtle)] border-l-[3px] border-[var(--accent)] px-1.5 py-1 text-left overflow-hidden z-10 hover:brightness-95 transition-opacity"
                        style={{
                          top: `${top + 1}px`,
                          height: `${height - 2}px`,
                          left: `calc(${p.colIndex * widthPct}% + 2px)`,
                          width: `calc(${widthPct}% - 4px)`,
                        }}
                      >
                        <div className="text-[12px] font-semibold text-[var(--text)] truncate leading-tight">
                          {ev.title}
                        </div>
                        <div className="text-[11px] tabular-nums text-[var(--text-secondary)] truncate">
                          {ev.startTime}
                        </div>
                      </button>
                    );
                  })}

                  {/* Editable tasks (with drag-move & resize handle) */}
                  {colTasks.map((t) => {
                    const p = placements[`tk:${t.id}`] || { colIndex: 0, colCount: 1 };
                    const isDragging = dragPreview?.taskId === t.id;
                    const s = isDragging
                      ? dragPreview.previewStartMins
                      : timeToMinutes(t.startTime) ?? 540;
                    const origEn = timeToMinutes(t.endTime) ?? s + 60;
                    const dur = isDragging
                      ? dragPreview.previewDurMins
                      : Math.max(15, (origEn < s ? 1440 : origEn) - s);
                    const top = ((s - GRID_START_HOUR * 60) / 60) * PX_PER_HOUR;
                    const height = Math.max(28, (dur / 60) * PX_PER_HOUR);
                    const widthPct = 100 / p.colCount;

                    return (
                      <div
                        key={t.id}
                        onPointerDown={(e) => startPointerEdit(e, t, 'move')}
                        onClick={(e) => {
                          if (!dragPreview) onSelectTask(t.id, e.currentTarget);
                        }}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectTask(t.id, e.currentTarget);
                          } else if (e.altKey && e.key === 'ArrowDown') {
                            e.preventDefault();
                            shiftTaskBy(t, 15);
                          } else if (e.altKey && e.key === 'ArrowUp') {
                            e.preventDefault();
                            shiftTaskBy(t, -15);
                          }
                        }}
                        className={`group absolute rounded-[8px] px-1.5 ${
                          height <= 32 ? 'py-0.5 flex items-center' : 'py-1'
                        } text-left overflow-hidden cursor-grab active:cursor-grabbing z-10 ${
                          isDragging
                            ? dragPreview.valid
                              ? 'bg-[var(--accent-soft)] border border-dashed border-[var(--accent)] z-30'
                              : 'bg-[var(--terra-soft)] border border-dashed border-[var(--terra)] z-30'
                            : t.done
                            ? 'bg-[var(--ok-soft)] opacity-60'
                            : 'bg-[var(--accent-soft)] border border-[var(--accent)]/25'
                        }`}
                        style={{
                          top: `${top + 1}px`,
                          height: `${height - 2}px`,
                          left: `calc(${p.colIndex * widthPct}% + 2px)`,
                          width: `calc(${widthPct}% - 4px)`,
                        }}
                      >
                        <div className="text-[12px] font-semibold text-[var(--text)] truncate leading-tight">
                          {t.title}
                        </div>
                        {height > 32 && (
                          <div className="text-[11px] tabular-nums text-[var(--text-secondary)] truncate">
                            {minutesToTime(s)}–{minutesToTime(s + dur)}
                          </div>
                        )}
                        <div
                          onPointerDown={(e) => startPointerEdit(e, t, 'resize')}
                          title="Потянуть для изменения длительности"
                          className="opacity-0 group-hover:opacity-100 transition-opacity absolute bottom-0 inset-x-3 h-1.5 rounded-t-full bg-[var(--accent)]/55 cursor-ns-resize"
                        />
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </section>
      ) : (
        /* DAY VIEW (Mobile + Desktop) */
        <section
          key={selectedDate}
          {...daySwipe.handlers}
          style={{
            transform: daySwipe.offsetX ? `translate3d(${daySwipe.offsetX}px, 0, 0)` : undefined,
            transition: daySwipe.isDragging ? 'none' : 'transform 220ms var(--ease-ios)',
          }}
          className={`space-y-4 ${dateAnimClass}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[13.5px] text-[var(--text-secondary)] tabular-nums">
            <span>
              Событий: {formatDurationRu(stats.calMins)} · Задач: {formatDurationRu(stats.taskMins)} · Свободно:{' '}
              {formatDurationRu(stats.freeMins)}
            </span>
            <button
              type="button"
              onClick={() => setShowFreeWindows((v) => !v)}
              className={`min-h-[34px] px-3 rounded-full text-[12.5px] font-medium ${
                showFreeWindows
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
              }`}
            >
              {showFreeWindows ? 'Скрыть окна' : 'Показать окна'}
            </button>
          </div>

          {rows.length === 0 ? (
            <div className="py-10 text-center space-y-2 border-y border-[var(--border)]">
              <p className="text-[15px] text-[var(--text-secondary)]">На этот день ничего не запланировано</p>
              <button
                type="button"
                onClick={() => setEventSheetOpen(true)}
                className="min-h-[40px] px-4 rounded-[10px] bg-[var(--accent-soft)] text-[var(--accent)] text-[14px] font-medium"
              >
                Добавить встречу
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {rows.map((row) => {
                if (row.kind === 'now') {
                  return (
                    <div
                      key="now-hairline"
                      className="grid items-center gap-3 py-1.5 border-none"
                      style={{ gridTemplateColumns: '52px minmax(0, 1fr)' }}
                    >
                      <span className="text-right text-[12.5px] font-semibold tabular-nums text-[var(--accent)]">
                        {row.label}
                      </span>
                      <div className="flex items-center">
                        <span className="w-2 h-2 rounded-full bg-[var(--accent)] shrink-0" />
                        <span className="flex-1 h-px bg-[var(--accent)]/45" />
                      </div>
                    </div>
                  );
                }

                if (row.kind === 'calendar') {
                  const ev = row.event;
                  const readOnly = ev.source !== 'manual';
                  return (
                    <div
                      key={ev.id}
                      className="grid items-center gap-3 min-h-[56px] py-2"
                      style={{ gridTemplateColumns: '52px 26px minmax(0, 1fr) auto' }}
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
                        className="min-w-0 text-left"
                      >
                        <div className="text-[15.5px] font-medium text-[var(--text)] truncate">
                          {ev.title}
                        </div>
                        <div className="text-[13px] text-[var(--text-secondary)] flex items-center gap-1.5 flex-wrap">
                          <span>{SOURCE_BADGE[ev.source || 'icloud']}</span>
                          {ev.location && (
                            <span className="inline-flex items-center gap-0.5 truncate">
                              · <MapPin className="w-3 h-3 shrink-0" strokeWidth={1.75} />
                              {ev.location}
                            </span>
                          )}
                        </div>
                      </button>
                      {readOnly ? (
                        <Lock className="w-4 h-4 text-[var(--text-tertiary)] mr-1" strokeWidth={1.75} />
                      ) : (
                        <button
                          type="button"
                          onClick={() => onDeleteCustomEvent(ev.id)}
                          aria-label={`Удалить «${ev.title}»`}
                          className="min-h-[40px] px-2.5 rounded-[8px] text-[13px] text-[var(--terra)] hover:bg-[var(--terra-soft)]"
                        >
                          Удалить
                        </button>
                      )}
                    </div>
                  );
                }

                if (row.kind === 'task') {
                  const t = row.task;
                  return (
                    <div
                      key={t.id}
                      className={`relative grid items-center gap-3 min-h-[56px] py-2 ${
                        t.done ? 'opacity-55' : ''
                      }`}
                      style={{ gridTemplateColumns: '52px 34px minmax(0, 1fr) auto' }}
                    >
                      <div className="text-right text-[13px] leading-[17px] tabular-nums text-[var(--text-secondary)]">
                        <div>{t.startTime || '—'}</div>
                        {t.endTime && (
                          <div className="text-[12px] text-[var(--text-tertiary)]">{t.endTime}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => onToggleTask(t.id)}
                        aria-label={
                          t.done
                            ? `Вернуть задачу «${t.title}» в активные`
                            : `Отметить выполненной задачу «${t.title}»`
                        }
                        aria-pressed={t.done}
                        className="min-h-[44px] min-w-[34px] -mx-1 flex items-center justify-center rounded-full"
                      >
                        <span
                          className={`w-[22px] h-[22px] rounded-full border-[1.5px] flex items-center justify-center transition-colors ${
                            t.done
                              ? 'bg-[var(--ok)] border-[var(--ok)] text-white animate-check-pop'
                              : 'border-[var(--ctrl-border)]'
                          }`}
                        >
                          {t.done && <Check className="w-3.5 h-3.5" strokeWidth={2.5} />}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => onSelectTask(t.id, e.currentTarget)}
                        className="min-w-0 text-left"
                      >
                        <div
                          className={`text-[15.5px] font-medium truncate ${
                            t.done ? 'line-through text-[var(--text-tertiary)]' : 'text-[var(--text)]'
                          }`}
                        >
                          {t.title}
                        </div>
                        <div className="text-[13px] text-[var(--text-secondary)]">{t.tag}</div>
                      </button>

                      <button
                        type="button"
                        onClick={() => setMenuTaskId(menuTaskId === t.id ? null : t.id)}
                        aria-label={`Действия для «${t.title}»`}
                        className="min-h-[44px] min-w-[40px] rounded-[10px] flex items-center justify-center text-[var(--text-tertiary)] hover:bg-[var(--bg-subtle)]"
                      >
                        <MoreHorizontal className="w-4 h-4" strokeWidth={1.75} />
                      </button>

                      {menuTaskId === t.id && (
                        <div
                          role="menu"
                          className="absolute right-0 top-12 z-20 min-w-[176px] rounded-[12px] bg-[var(--bg-elevated)] shadow-pop p-1.5 space-y-0.5"
                        >
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              shiftTaskBy(t, -15);
                              setMenuTaskId(null);
                            }}
                            className="w-full min-h-[40px] px-3 rounded-[8px] text-[13.5px] text-left hover:bg-[var(--bg-subtle)]"
                          >
                            Раньше на 15 мин
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              shiftTaskBy(t, 15);
                              setMenuTaskId(null);
                            }}
                            className="w-full min-h-[40px] px-3 rounded-[8px] text-[13.5px] text-left hover:bg-[var(--bg-subtle)]"
                          >
                            Позже на 15 мин
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMenuTaskId(null);
                              onSelectTask(t.id);
                            }}
                            className="w-full min-h-[40px] px-3 rounded-[8px] text-[13.5px] text-left hover:bg-[var(--bg-subtle)]"
                          >
                            Редактировать
                          </button>
                        </div>
                      )}
                    </div>
                  );
                }

                const fw = row.window;
                return (
                  <div
                    key={`fw-${fw.startTime}-${fw.endTime}`}
                    className="grid items-center gap-3 min-h-[48px] py-1.5"
                    style={{ gridTemplateColumns: '52px 26px minmax(0, 1fr) auto' }}
                  >
                    <div className="text-right text-[13px] tabular-nums text-[var(--text-tertiary)]">
                      {fw.startTime}
                    </div>
                    <div className="flex items-center justify-center">
                      <span className="h-4 border-l-2 border-dotted border-[var(--ctrl-border)]" />
                    </div>
                    <button
                      type="button"
                      onClick={() => openSlotBuilder(selectedDate, fw)}
                      className="text-left text-[14px] text-[var(--text-secondary)] hover:text-[var(--text)]"
                    >
                      Свободно {formatDurationRu(fw.durationMins)} · {fw.startTime}–{fw.endTime}
                    </button>
                    <button
                      type="button"
                      onClick={() => openSlotBuilder(selectedDate, fw)}
                      aria-label={`Добавить задачу в окно ${fw.startTime}–${fw.endTime}`}
                      className="min-h-[40px] min-w-[40px] px-2.5 rounded-[9px] text-[13px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] inline-flex items-center justify-center gap-1"
                    >
                      <Plus className="w-4 h-4" strokeWidth={1.75} />
                      <span className="hidden sm:inline">Слот</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Add Fixed Event Sheet */}
      <BottomSheet
        open={eventSheetOpen}
        onClose={() => setEventSheetOpen(false)}
        title={`Встреча (${selectedDate})`}
      >
        <form onSubmit={handleCreateEvent} className="space-y-3.5">
          <div>
            <label className="block text-[13px] font-medium text-[var(--text-secondary)] mb-1">
              Название
            </label>
            <input
              type="text"
              required
              placeholder="Консультация на кафедре"
              value={evTitle}
              onChange={(e) => setEvTitle(e.target.value)}
              className="w-full rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2.5 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[13px] font-medium text-[var(--text-secondary)] mb-1">
                Начало
              </label>
              <input
                type="time"
                required
                value={evStart}
                onChange={(e) => setEvStart(e.target.value)}
                className="w-full rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2 tabular-nums text-[var(--text)]"
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-[var(--text-secondary)] mb-1">
                Конец
              </label>
              <input
                type="time"
                required
                value={evEnd}
                onChange={(e) => setEvEnd(e.target.value)}
                className="w-full rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2 tabular-nums text-[var(--text)]"
              />
            </div>
          </div>
          <div>
            <label className="block text-[13px] font-medium text-[var(--text-secondary)] mb-1">
              Место (опционально)
            </label>
            <input
              type="text"
              placeholder="Аудитория 304"
              value={evLoc}
              onChange={(e) => setEvLoc(e.target.value)}
              className="w-full rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2 text-[var(--text)]"
            />
          </div>
          {evTimeError && <p className="text-[13px] text-[var(--terra)] font-medium">{evTimeError}</p>}
          <button
            type="submit"
            className="w-full min-h-[44px] rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] font-medium text-[15px] inline-flex items-center justify-center gap-2"
          >
            <Calendar className="w-4 h-4" strokeWidth={1.75} />
            <span>Поставить в расписание</span>
          </button>
        </form>
      </BottomSheet>

      {/* Add Task in Free Window Sheet */}
      <BottomSheet
        open={slotSheetOpen}
        onClose={() => setSlotSheetOpen(false)}
        title={`Задача в окно (${slotDate})`}
      >
        <form onSubmit={handleCreateSlotTask} className="space-y-3.5">
          <div>
            <label className="block text-[13px] font-medium text-[var(--text-secondary)] mb-1">
              Задача
            </label>
            <input
              type="text"
              required
              placeholder="Вычертить разрез"
              value={slotTitle}
              onChange={(e) => setSlotTitle(e.target.value)}
              className="w-full rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2.5 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[13px] font-medium text-[var(--text-secondary)] mb-1">
                С
              </label>
              <input
                type="time"
                required
                value={slotStart}
                onChange={(e) => setSlotStart(e.target.value)}
                className="w-full rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2 tabular-nums text-[var(--text)]"
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-[var(--text-secondary)] mb-1">
                До
              </label>
              <input
                type="time"
                required
                value={slotEnd}
                onChange={(e) => setSlotEnd(e.target.value)}
                className="w-full rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2 tabular-nums text-[var(--text)]"
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {TAGS.map((tg) => (
              <button
                key={tg}
                type="button"
                onClick={() => setSlotTag(tg)}
                className={`min-h-[36px] px-3 rounded-full text-[13px] font-medium ${
                  slotTag === tg
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                }`}
              >
                {tg}
              </button>
            ))}
          </div>
          {slotTimeError && <p className="text-[13px] text-[var(--terra)] font-medium">{slotTimeError}</p>}
          <button
            type="submit"
            className="w-full min-h-[44px] rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] font-medium text-[15px] inline-flex items-center justify-center gap-2"
          >
            <Clock className="w-4 h-4" strokeWidth={1.75} />
            <span>Поставить задачу</span>
          </button>
        </form>
      </BottomSheet>
    </div>
  );
};
