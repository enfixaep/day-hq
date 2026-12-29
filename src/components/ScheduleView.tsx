import React, { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  Check,
  ChevronRight,
  Clock,
  MapPin,
  Plus,
  Trash2,
} from 'lucide-react';
import { CalendarSource, LessonBlock, ScheduledTask, TaskTag } from '../types';
import {
  computeFreeWindowsForDay,
  formatDurationRu,
  formatRussianHeaderDate,
  formatShortDay,
  FreeWindow,
  getNextNDays,
  minutesToTime,
  parseLocalISO,
  pluralRu,
  timeToMinutes,
  todayISO,
} from '../lib/dates';
import { BottomSheet } from './BottomSheet';

const TAGS: TaskTag[] = ['Учёба', 'Быт', 'Зал', 'Личное'];

const SOURCE_BADGE: Record<CalendarSource, { label: string; cls: string }> = {
  icloud: {
    label: 'iCloud',
    cls: 'bg-[var(--accent-soft)] text-[var(--accent)]',
  },
  gcal: {
    label: 'Google',
    cls: 'bg-[var(--ok-soft)] text-[var(--ok)]',
  },
  manual: {
    label: 'План',
    cls: 'bg-[var(--terra-soft)] text-[var(--terra)]',
  },
};

interface ScheduleViewProps {
  calendarEvents: LessonBlock[];
  tasks: ScheduledTask[];
  onSelectTask: (task: ScheduledTask) => void;
  onSelectEvent: (event: LessonBlock) => void;
  onToggleTask: (taskId: string) => void;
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
  | { kind: 'free'; sortMins: number; window: FreeWindow };

export const ScheduleView: React.FC<ScheduleViewProps> = ({
  calendarEvents,
  tasks,
  onSelectTask,
  onSelectEvent,
  onToggleTask,
  onAddTaskAtSlot,
  onAddCustomEvent,
  onDeleteCustomEvent,
}) => {
  const today = todayISO();
  const [selectedDate, setSelectedDate] = useState(today);
  const [showFreeWindows, setShowFreeWindows] = useState(true);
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
    const id = window.setInterval(tick, 60000);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pageshow', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pageshow', tick);
    };
  }, []);

  // Add fixed calendar event sheet
  const [eventSheetOpen, setEventSheetOpen] = useState(false);
  const [evTitle, setEvTitle] = useState('');
  const [evLoc, setEvLoc] = useState('');
  const [evStart, setEvStart] = useState('14:00');
  const [evEnd, setEvEnd] = useState('15:30');
  const [evTimeError, setEvTimeError] = useState<string | null>(null);

  // Add task into free window sheet
  const [slotSheetOpen, setSlotSheetOpen] = useState(false);
  const [slotTitle, setSlotTitle] = useState('');
  const [slotTag, setSlotTag] = useState<TaskTag>('Учёба');
  const [slotStart, setSlotStart] = useState('14:00');
  const [slotEnd, setSlotEnd] = useState('15:00');
  const [slotTimeError, setSlotTimeError] = useState<string | null>(null);

  const days14 = useMemo(() => getNextNDays(today, 14), [today]);
  const { weekday, dayMonth } = formatRussianHeaderDate(selectedDate);

  const dayCalendar = useMemo(
    () => calendarEvents.filter((e) => e.date === selectedDate),
    [calendarEvents, selectedDate]
  );

  const dayTasks = useMemo(
    () => tasks.filter((t) => t.date === selectedDate),
    [tasks, selectedDate]
  );

  const freeWindows = useMemo(() => {
    const nowDate = parseLocalISO(today);
    nowDate.setHours(Math.floor(nowMins / 60), nowMins % 60, 0, 0);
    return computeFreeWindowsForDay(selectedDate, dayCalendar, dayTasks, 60, nowDate);
  }, [selectedDate, dayCalendar, dayTasks, today, nowMins]);

  const stats = useMemo(() => {
    let calMins = 0;
    for (const c of dayCalendar) {
      const s = timeToMinutes(c.startTime);
      const e = timeToMinutes(c.endTime);
      calMins += s !== null && e !== null && e > s ? e - s : 60;
    }
    let taskMins = 0;
    for (const t of dayTasks) {
      if (t.done) continue;
      const s = timeToMinutes(t.startTime);
      const e = timeToMinutes(t.endTime);
      taskMins += s !== null && e !== null && e > s ? e - s : 45;
    }
    const freeMins = freeWindows.reduce((acc, w) => acc + w.durationMins, 0);
    return {
      calHours: (calMins / 60).toFixed(1),
      taskHours: (taskMins / 60).toFixed(1),
      freeHours: (freeMins / 60).toFixed(1),
    };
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
    list.sort((a, b) => a.sortMins - b.sortMins);
    return list;
  }, [dayCalendar, dayTasks, freeWindows, showFreeWindows]);

  const openSlotBuilder = (win: FreeWindow) => {
    const sMins = timeToMinutes(win.startTime) ?? 840;
    setSlotStart(win.startTime);
    setSlotEnd(minutesToTime(Math.min(timeToMinutes(win.endTime) ?? sMins + 60, sMins + 60)));
    setSlotTitle('');
    setSlotSheetOpen(true);
  };

  const handleCreateEvent = (e: React.FormEvent) => {
    e.preventDefault();
    if (!evTitle.trim()) return;
    const s = timeToMinutes(evStart);
    const en = timeToMinutes(evEnd);
    if (s === null || en === null || en <= s) {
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
    const s = timeToMinutes(slotStart);
    const en = timeToMinutes(slotEnd);
    if (s === null || en === null || en <= s) {
      setSlotTimeError('Время окончания должно быть позже начала');
      return;
    }
    setSlotTimeError(null);
    onAddTaskAtSlot({
      title: slotTitle,
      tag: slotTag,
      date: selectedDate,
      startTime: slotStart,
      endTime: slotEnd,
    });
    setSlotTitle('');
    setSlotSheetOpen(false);
  };

  return (
    <div className="space-y-5 pb-8">
      {/* 1. 14-Day Selector Strip */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] p-3">
        <div className="flex items-center justify-between mb-2 px-1">
          <span className="text-[13px] font-medium text-[var(--text-secondary)]">
            Календарь на 14 дней
          </span>
          {selectedDate !== today && (
            <button
              type="button"
              onClick={() => setSelectedDate(today)}
              className="text-[12px] font-medium text-[var(--accent)] px-2 py-0.5 rounded-lg bg-[var(--accent-soft)]"
            >
              Вернуться в сегодня
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
          {days14.map((d) => {
            const { dow, dayNum, isWeekend } = formatShortDay(d);
            const isSelected = d === selectedDate;
            const hasCal = calendarEvents.some((e) => e.date === d);
            const hasTasks = tasks.some((t) => t.date === d && !t.done);

            return (
              <button
                key={d}
                type="button"
                onClick={() => setSelectedDate(d)}
                className={`min-w-[46px] shrink-0 rounded-xl py-2 px-1.5 flex flex-col items-center transition-colors ${
                  isSelected
                    ? 'bg-[var(--text)] text-[var(--bg-elevated)] shadow-xs'
                    : 'bg-[var(--bg)] text-[var(--text)] border border-[var(--border)]'
                }`}
              >
                <span
                  className={`text-[10.5px] ${
                    isSelected
                      ? 'opacity-80'
                      : isWeekend
                      ? 'text-[var(--terra)]'
                      : 'text-[var(--text-tertiary)]'
                  }`}
                >
                  {dow}
                </span>
                <span className="text-[14px] font-semibold tabular-nums mt-0.5">{dayNum}</span>
                <div className="flex items-center gap-1 mt-1 h-1.5">
                  {hasCal && (
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        isSelected ? 'bg-[var(--bg-elevated)]' : 'bg-[var(--accent)]'
                      }`}
                    />
                  )}
                  {hasTasks && (
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        isSelected ? 'bg-[var(--terra)]' : 'bg-[var(--border-strong)]'
                      }`}
                    />
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 2. Selected Day Summary & Actions */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[15px] font-semibold text-[var(--text)]">
              {weekday}, {dayMonth}
            </div>
            <div className="text-[12px] tabular-nums text-[var(--text-secondary)] mt-0.5">
              По календарю: {stats.calHours} ч · Задачи: {stats.taskHours} ч · Свободно: ~
              {stats.freeHours} ч
            </div>
          </div>

          <button
            type="button"
            onClick={() => setEventSheetOpen(true)}
            className="min-h-[44px] h-11 px-3.5 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] text-[12.5px] font-medium flex items-center gap-1.5 shrink-0 active:scale-95 transition-transform"
          >
            <Plus className="w-4 h-4" strokeWidth={1.75} />
            Встреча
          </button>
        </div>

        <div className="mt-3 pt-2.5 border-t border-[var(--border)] flex items-center justify-between gap-2 text-[12px]">
          <span className="text-[var(--text-tertiary)] truncate min-w-0">
            iCloud (.ics) + Google
          </span>
          <button
            type="button"
            onClick={() => setShowFreeWindows((v) => !v)}
            className={`shrink-0 whitespace-nowrap px-2.5 py-1 rounded-lg font-medium transition-colors ${
              showFreeWindows
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'bg-[var(--bg-subtle)] text-[var(--text-tertiary)]'
            }`}
          >
            {showFreeWindows ? 'Окна показаны' : 'Показать окна'}
          </button>
        </div>
      </section>

      {/* 3. Chronological Day Schedule (Calendar Events + Tasks + Free Windows) */}
      <section className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-[14px] font-medium text-[var(--text-secondary)]">
            Карта дня ({dayCalendar.length} в календаре · {dayTasks.length}{' '}
            {pluralRu(dayTasks.length, 'задача', 'задачи', 'задач')})
          </h2>
        </div>

        {rows.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border-strong)] px-4 py-8 text-center">
            <p className="text-[14px] text-[var(--text-secondary)]">
              На этот день нет ни встреч, ни слотов
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {rows.map((row) => {
              if (row.kind === 'calendar') {
                const { event } = row;
                const badge = SOURCE_BADGE[event.source || 'icloud'];
                return (
                  <div
                    key={event.id}
                    className="rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-3 flex items-center gap-3"
                  >
                    <div className="w-[88px] shrink-0 text-[12.5px] font-semibold tabular-nums text-[var(--text)]">
                      {event.startTime}–{event.endTime}
                    </div>
                    <Calendar className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.75} />
                    <div
                      onClick={() => {
                        if (event.source === 'manual') onSelectEvent(event);
                      }}
                      className={`flex-1 min-w-0 ${event.source === 'manual' ? 'cursor-pointer' : ''}`}
                    >
                      <div className="flex items-center gap-1.5 mb-0.5">
                        <span
                          className={`px-1.5 py-0.2 rounded text-[10.5px] font-medium ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                        {event.location && (
                          <span className="text-[11.5px] text-[var(--text-tertiary)] flex items-center gap-0.5 truncate">
                            <MapPin className="w-3 h-3 shrink-0" strokeWidth={1.75} />
                            {event.location}
                          </span>
                        )}
                      </div>
                      <div className="text-[14.5px] font-medium text-[var(--text)] truncate">
                        {event.title}
                      </div>
                    </div>
                    {event.source === 'manual' && (
                      <button
                        type="button"
                        onClick={() => onDeleteCustomEvent(event.id)}
                        aria-label="Удалить событие"
                        className="h-11 w-11 rounded-xl flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--terra)] transition-colors"
                      >
                        <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                      </button>
                    )}
                  </div>
                );
              }

              if (row.kind === 'task') {
                const { task } = row;
                return (
                  <div
                    key={task.id}
                    className={`rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-2 flex items-center gap-1.5 ${
                      task.done ? 'opacity-55' : ''
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onToggleTask(task.id)}
                      aria-label={
                        task.done
                          ? `Вернуть задачу «${task.title}» в активные`
                          : `Отметить выполненной задачу «${task.title}»`
                      }
                      aria-pressed={task.done}
                      className="min-h-[44px] min-w-[44px] shrink-0 flex items-center justify-center rounded-xl transition-colors"
                    >
                      <span
                        className={`h-5 w-5 rounded-full border flex items-center justify-center ${
                          task.done
                            ? 'bg-[var(--ok)] border-[var(--ok)] text-white'
                            : 'border-[var(--border-strong)]'
                        }`}
                      >
                        {task.done && <Check className="w-3 h-3 stroke-[2.5]" />}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectTask(task)}
                      className="flex-1 min-w-0 text-left"
                    >
                      <div className="text-[11.5px] tabular-nums text-[var(--text-secondary)]">
                        {task.startTime}
                        {task.endTime ? `–${task.endTime}` : ''} · Слот задачи ({task.tag})
                      </div>
                      <div
                        className={`text-[14.5px] font-medium truncate ${
                          task.done ? 'line-through text-[var(--text-tertiary)]' : 'text-[var(--text)]'
                        }`}
                      >
                        {task.title}
                      </div>
                    </button>
                    <ChevronRight className="w-4 h-4 text-[var(--text-tertiary)] shrink-0 mr-1" strokeWidth={1.75} />
                  </div>
                );
              }

              const { window: fw } = row;
              return (
                <div
                  key={`fw-${fw.startTime}-${fw.endTime}`}
                  className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg)]/60 px-4 py-3 flex items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Clock className="w-4 h-4 text-[var(--text-tertiary)] shrink-0" strokeWidth={1.75} />
                    <div>
                      <div className="font-mono-num text-[12.5px] font-medium text-[var(--text-secondary)]">
                        Свободное окно · {fw.startTime}–{fw.endTime}
                      </div>
                      <div className="text-[11.5px] text-[var(--text-tertiary)]">
                        Чистое время с учётом буферов: {formatDurationRu(fw.durationMins)}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => openSlotBuilder(fw)}
                    className="min-h-[40px] px-3 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[12.5px] font-medium text-[var(--text)] shrink-0 active:scale-95 transition-transform"
                  >
                    + Слот
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Sheet: Add Fixed Calendar Event */}
      <BottomSheet
        open={eventSheetOpen}
        onClose={() => setEventSheetOpen(false)}
        title={`Событие в расписание (${selectedDate})`}
      >
        <form onSubmit={handleCreateEvent} className="space-y-3.5">
          <div>
            <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
              Название встречи / пары / дела
            </label>
            <input
              type="text"
              required
              placeholder="Напр.: Консультация на кафедре / Замеры"
              value={evTitle}
              onChange={(e) => setEvTitle(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                Начало
              </label>
              <input
                type="time"
                required
                value={evStart}
                onChange={(e) => setEvStart(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 tabular-nums text-[var(--text)]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                Конец
              </label>
              <input
                type="time"
                required
                value={evEnd}
                onChange={(e) => setEvEnd(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 tabular-nums text-[var(--text)]"
              />
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
              Место / аудитория (опционально)
            </label>
            <input
              type="text"
              placeholder="Ауд. 304 / Центр"
              value={evLoc}
              onChange={(e) => setEvLoc(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          {evTimeError && (
            <p className="text-[12px] text-[var(--terra)] font-medium">{evTimeError}</p>
          )}

          <p className="text-[11.5px] text-[var(--text-tertiary)]">
            Если на эти часы уже стоял гибкий слот задачи, он автоматически сдвинется в ближайшее свободное окно.
          </p>

          <button
            type="submit"
            className="w-full h-11 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] font-medium flex items-center justify-center gap-2"
          >
            <Calendar className="w-4 h-4" strokeWidth={1.75} />
            Поставить в расписание
          </button>
        </form>
      </BottomSheet>

      {/* Sheet: Place Task into Free Window */}
      <BottomSheet
        open={slotSheetOpen}
        onClose={() => setSlotSheetOpen(false)}
        title={`Занять свободное окно (${selectedDate})`}
      >
        <form onSubmit={handleCreateSlotTask} className="space-y-3.5">
          <div>
            <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
              Задача на этот слот
            </label>
            <input
              type="text"
              required
              placeholder="Напр.: Вычертить разрез в AutoCAD"
              value={slotTitle}
              onChange={(e) => setSlotTitle(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                С
              </label>
              <input
                type="time"
                required
                value={slotStart}
                onChange={(e) => setSlotStart(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 tabular-nums text-[var(--text)]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
                До
              </label>
              <input
                type="time"
                required
                value={slotEnd}
                onChange={(e) => setSlotEnd(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 tabular-nums text-[var(--text)]"
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {TAGS.map((tg) => (
              <button
                key={tg}
                type="button"
                onClick={() => setSlotTag(tg)}
                className={`px-3 py-1.5 rounded-xl text-[12.5px] font-medium ${
                  slotTag === tg
                    ? 'bg-[var(--accent)] text-white'
                    : 'bg-[var(--bg)] border border-[var(--border)] text-[var(--text-secondary)]'
                }`}
              >
                {tg}
              </button>
            ))}
          </div>

          {slotTimeError && (
            <p className="text-[12px] text-[var(--terra)] font-medium">{slotTimeError}</p>
          )}

          <button
            type="submit"
            className="w-full h-11 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] font-medium flex items-center justify-center gap-2"
          >
            <Clock className="w-4 h-4" strokeWidth={1.75} />
            Поставить задачу в слот
          </button>
        </form>
      </BottomSheet>
    </div>
  );
};
