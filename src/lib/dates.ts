import {
  DeadlineItem,
  DeadlineSize,
  HQState,
  LessonBlock,
  RoutineRule,
  ScheduledTask,
} from '../types';

export function formatLocalISO(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function todayISO(): string {
  return formatLocalISO(new Date());
}

export function parseLocalISO(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function addDaysISO(iso: string, delta: number): string {
  const dt = parseLocalISO(iso);
  dt.setDate(dt.getDate() + delta);
  return formatLocalISO(dt);
}

export function getNextNDays(startIso: string, count: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(addDaysISO(startIso, i));
  }
  return out;
}

export function getLastNDays(endIso: string, count: number): string[] {
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    out.push(addDaysISO(endIso, -i));
  }
  return out;
}

const RU_WEEKDAYS_SHORT = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const RU_WEEKDAYS_FULL = [
  'Воскресенье',
  'Понедельник',
  'Вторник',
  'Среда',
  'Четверг',
  'Пятница',
  'Суббота',
];
const RU_MONTHS_GEN = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
];

export function formatRussianHeaderDate(iso: string): { weekday: string; dayMonth: string } {
  const dt = parseLocalISO(iso);
  return {
    weekday: RU_WEEKDAYS_FULL[dt.getDay()],
    dayMonth: `${dt.getDate()} ${RU_MONTHS_GEN[dt.getMonth()]}`,
  };
}

export function formatShortDay(iso: string): { dow: string; dayNum: string; isWeekend: boolean } {
  const dt = parseLocalISO(iso);
  const dowIdx = dt.getDay();
  return {
    dow: RU_WEEKDAYS_SHORT[dowIdx],
    dayNum: String(dt.getDate()),
    isWeekend: dowIdx === 0 || dowIdx === 6,
  };
}

export function daysUntil(fromIso: string, targetIso: string): number {
  const a = parseLocalISO(fromIso);
  const b = parseLocalISO(targetIso);
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

export function timeToMinutes(hhmm?: string): number | null {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const match = hhmm.match(/^\s*(\d{1,2}):(\d{2})\s*$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h === 24 && m === 0) return 1440;
  if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return h * 60 + m;
  return null;
}

export function minutesToTime(mins: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(mins)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatDurationRu(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${h} ч ${m} мин`;
  if (h > 0) return `${h} ч`;
  return `${m} мин`;
}

export function pluralRu(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n) % 100;
  const n1 = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (n1 > 1 && n1 < 5) return few;
  if (n1 === 1) return one;
  return many;
}

/**
 * Combines iCloud .ics events, synced Google Calendar events, and manual fixed schedule events
 * into a single deduplicated chronological calendar list.
 */
export function getUnifiedCalendarEvents(state: Pick<HQState, 'lessonsCache' | 'gcalEventsCache' | 'customEvents' | 'tasks'>): LessonBlock[] {
  const taskGcalIds = new Set(
    (state.tasks || []).map((t) => t.gcalEventId).filter((id): id is string => Boolean(id))
  );

  const map = new Map<string, LessonBlock>();

  for (const l of state.lessonsCache || []) {
    if (l.gcalEventId && taskGcalIds.has(l.gcalEventId)) continue;
    const key = `${l.date}|${l.startTime}|${l.title.trim().toLowerCase()}`;
    map.set(key, { ...l, source: l.source || 'icloud' });
  }

  for (const g of state.gcalEventsCache || []) {
    if (g.gcalEventId && taskGcalIds.has(g.gcalEventId)) continue;
    const key = `${g.date}|${g.startTime}|${g.title.trim().toLowerCase()}`;
    if (!map.has(key)) {
      map.set(key, { ...g, source: 'gcal' });
    }
  }

  for (const c of state.customEvents || []) {
    const key = `${c.date}|${c.startTime}|${c.title.trim().toLowerCase()}`;
    map.set(key, { ...c, source: c.source || 'manual' });
  }

  return Array.from(map.values()).sort((a, b) =>
    a.date === b.date ? a.startTime.localeCompare(b.startTime) : a.date.localeCompare(b.date)
  );
}

export interface FreeWindow {
  startTime: string;
  endTime: string;
  durationMins: number;
}

function getDayOccupancyInterval(
  itemDate: string,
  startTime: string | undefined,
  endTime: string | undefined,
  targetDateIso: string,
  prevDateIso: string,
  isContinuation?: boolean
): [number, number] | null {
  const s = timeToMinutes(startTime);
  const e = timeToMinutes(endTime);
  if (s === null || e === null || e === s) return null;

  if (itemDate === targetDateIso) {
    return [s, e < s ? 1440 : e];
  }
  if (itemDate === prevDateIso && !isContinuation && endTime !== '24:00' && e < s && e > 0) {
    return [0, e];
  }
  return null;
}

/**
 * Computes clean free windows (>= minDurationMins, default 60m) during waking hours (08:30–22:00)
 * on `dateIso`, respecting a 25-min buffer around fixed calendar blocks and a 10-min buffer
 * after open tasks, including overnight items carrying over from the previous day.
 */
export function computeFreeWindowsForDay(
  dateIso: string,
  calendarEvents: LessonBlock[],
  tasks: ScheduledTask[],
  minDurationMins = 60,
  now: Date = new Date()
): FreeWindow[] {
  const DAY_START = 8 * 60 + 30;
  const DAY_END = 22 * 60 + 30;
  const CAL_BUFFER = 25;
  const prevDateIso = addDaysISO(dateIso, -1);

  const isToday = dateIso === formatLocalISO(now);
  const currentMins = isToday ? now.getHours() * 60 + now.getMinutes() : 0;
  let effectiveStart = DAY_START;
  if (isToday && currentMins + 15 > effectiveStart) {
    effectiveStart = Math.ceil((currentMins + 15) / 15) * 15;
  }
  if (effectiveStart >= DAY_END) return [];

  const blocked: Array<[number, number]> = [];

  for (const ev of calendarEvents) {
    const occ = getDayOccupancyInterval(
      ev.date,
      ev.startTime,
      ev.endTime,
      dateIso,
      prevDateIso,
      ev.isContinuation
    );
    if (!occ) continue;
    const bs = Math.max(effectiveStart, occ[0] - CAL_BUFFER);
    const be = Math.min(DAY_END, occ[1] + CAL_BUFFER);
    if (be > bs) blocked.push([bs, be]);
  }

  for (const t of tasks) {
    if (t.done) continue;
    const occ = getDayOccupancyInterval(t.date, t.startTime, t.endTime, dateIso, prevDateIso);
    if (!occ) continue;
    const bs = Math.max(effectiveStart, occ[0]);
    const be = Math.min(DAY_END, occ[1] + 10);
    if (be > bs) blocked.push([bs, be]);
  }

  blocked.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const interval of blocked) {
    if (!merged.length || interval[0] > merged[merged.length - 1][1]) {
      merged.push([...interval]);
    } else {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], interval[1]);
    }
  }

  const windows: FreeWindow[] = [];
  let cursor = effectiveStart;

  for (const [bStart, bEnd] of merged) {
    if (bStart - cursor >= minDurationMins) {
      const snappedStart = Math.ceil(cursor / 15) * 15;
      const snappedEnd = Math.floor(bStart / 15) * 15;
      if (snappedEnd - snappedStart >= minDurationMins) {
        windows.push({
          startTime: minutesToTime(snappedStart),
          endTime: minutesToTime(snappedEnd),
          durationMins: snappedEnd - snappedStart,
        });
      }
    }
    cursor = Math.max(cursor, bEnd);
  }

  if (DAY_END - cursor >= minDurationMins) {
    const snappedStart = Math.ceil(cursor / 15) * 15;
    if (DAY_END - snappedStart >= minDurationMins) {
      windows.push({
        startTime: minutesToTime(snappedStart),
        endTime: minutesToTime(DAY_END),
        durationMins: DAY_END - snappedStart,
      });
    }
  }

  return windows;
}

/**
 * Finds the next clean free window of `durationMins` (default 60m) on `dateIso`
 * that NEVER overlaps university lessons or calendar events (with a 25-min travel/break buffer)
 * and avoids already scheduled tasks.
 */
export function findSmartSlotForDay(
  dateIso: string,
  lessons: LessonBlock[],
  tasks: ScheduledTask[],
  durationMins = 60,
  now: Date = new Date()
): { startTime: string; endTime: string } | null {
  const LESSON_BUFFER = 25;
  const TASK_BUFFER = 10;
  const prevDateIso = addDaysISO(dateIso, -1);

  const isToday = dateIso === formatLocalISO(now);
  const currentMins = isToday ? now.getHours() * 60 + now.getMinutes() : 0;

  let earliest = 8 * 60 + 30;
  if (isToday && currentMins + 15 > earliest) {
    earliest = Math.ceil((currentMins + 15) / 15) * 15;
  }
  const latestEnd = 22 * 60 + 30;

  const blocked: Array<[number, number]> = [];

  for (const l of lessons) {
    const occ = getDayOccupancyInterval(
      l.date,
      l.startTime,
      l.endTime,
      dateIso,
      prevDateIso,
      l.isContinuation
    );
    if (!occ) continue;
    blocked.push([Math.max(0, occ[0] - LESSON_BUFFER), occ[1] + LESSON_BUFFER]);
  }

  for (const t of tasks) {
    if (t.done) continue;
    const occ = getDayOccupancyInterval(t.date, t.startTime, t.endTime, dateIso, prevDateIso);
    if (!occ) continue;
    blocked.push([occ[0], occ[1] + TASK_BUFFER]);
  }

  blocked.sort((a, b) => a[0] - b[0]);

  const merged: Array<[number, number]> = [];
  for (const interval of blocked) {
    if (!merged.length || interval[0] > merged[merged.length - 1][1]) {
      merged.push([...interval]);
    } else {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], interval[1]);
    }
  }

  let candidate = earliest;
  for (const [bStart, bEnd] of merged) {
    if (candidate + durationMins > latestEnd) {
      return null;
    }
    if (candidate + durationMins <= bStart) {
      return {
        startTime: minutesToTime(candidate),
        endTime: minutesToTime(candidate + durationMins),
      };
    }
    if (candidate < bEnd) {
      candidate = Math.ceil(bEnd / 15) * 15;
    }
  }

  if (candidate + durationMins <= latestEnd) {
    return {
      startTime: minutesToTime(candidate),
      endTime: minutesToTime(candidate + durationMins),
    };
  }

  return null;
}

export function findNextSlot(
  fromIso: string,
  events: LessonBlock[],
  tasks: ScheduledTask[],
  durationMins = 60,
  now: Date = new Date()
): { date: string; startTime: string; endTime: string } | null {
  for (let offset = 0; offset < 7; offset++) {
    const dayIso = addDaysISO(fromIso, offset);
    const slot = findSmartSlotForDay(dayIso, events, tasks, durationMins, now);
    if (slot) {
      return { date: dayIso, startTime: slot.startTime, endTime: slot.endTime };
    }
  }
  return null;
}

/**
 * Atomically defers multiple tasks sequentially so each deferred task receives
 * its own non-overlapping slot (preserving real task duration).
 */
export function planBatchDeferral(
  taskIds: string[],
  targetDate: string,
  calendarEvents: LessonBlock[],
  allTasks: ScheduledTask[],
  nowIso: string,
  now: Date = new Date()
): { tasks: ScheduledTask[]; movedCount: number } {
  const idSet = new Set(taskIds);
  const runningTasks: ScheduledTask[] = allTasks.filter((t) => !idSet.has(t.id));
  const deferredMap = new Map<string, ScheduledTask>();
  let movedCount = 0;

  for (const t of allTasks) {
    if (!idSet.has(t.id)) continue;
    const s0 = timeToMinutes(t.startTime);
    const e0 = timeToMinutes(t.endTime);
    const dur = s0 !== null && e0 !== null && e0 > s0 ? e0 - s0 : 60;
    const slot = findNextSlot(targetDate, calendarEvents, runningTasks, dur, now);
    if (!slot) {
      runningTasks.push(t);
      deferredMap.set(t.id, t);
      continue;
    }
    const sNew = timeToMinutes(slot.startTime) ?? 540;
    const updated: ScheduledTask = {
      ...t,
      date: slot.date,
      startTime: slot.startTime,
      endTime: minutesToTime(sNew + dur),
      icloudUid: t.icloudUid || t.id,
      updatedAt: nowIso,
    };
    runningTasks.push(updated);
    deferredMap.set(t.id, updated);
    movedCount++;
  }

  return {
    tasks: allTasks.map((t) => deferredMap.get(t.id) ?? t),
    movedCount,
  };
}

export function deadlineWeightHours(size: DeadlineSize): number {
  switch (size) {
    case 'S':
      return 1;
    case 'M':
      return 2.5;
    case 'L':
      return 7.5;
  }
}

export interface DayWorkload {
  date: string;
  lessonHours: number;
  lessonCount: number;
  eventHours: number;
  eventCount: number;
  taskHours: number;
  deadlinePressureHours: number;
  totalHours: number;
  level: 'calm' | 'moderate' | 'busy' | 'overload';
  dueDeadlines: DeadlineItem[];
}

export function compute14DayWorkload(
  startIso: string,
  lessons: LessonBlock[],
  tasks: ScheduledTask[],
  deadlines: DeadlineItem[]
): DayWorkload[] {
  const days = getNextNDays(startIso, 14);
  const pressureMap: Record<string, number> = {};
  for (const d of days) pressureMap[d] = 0;

  for (const dl of deadlines) {
    if (dl.done) continue;
    const totalSub = dl.subtasks.length;
    const doneSub = dl.subtasks.filter((s) => s.done).length;
    const remainingRatio = totalSub > 0 ? Math.max(0.15, (totalSub - doneSub) / totalSub) : 1;
    const remHours = deadlineWeightHours(dl.size) * remainingRatio;

    const spanDays = dl.size === 'L' ? 6 : dl.size === 'M' ? 3 : 1;
    const relevantDays: string[] = [];
    for (let offset = 0; offset < spanDays; offset++) {
      const targetDay = addDaysISO(dl.dueDate, -offset);
      if (targetDay >= startIso && targetDay in pressureMap) {
        relevantDays.push(targetDay);
      }
    }
    if (relevantDays.length > 0) {
      const perDay = remHours / relevantDays.length;
      for (const rd of relevantDays) {
        pressureMap[rd] += perDay;
      }
    }
  }

  return days.map((date) => {
    const dayAllCal = lessons.filter((l) => l.date === date);
    const dayLessons = dayAllCal.filter((l) => !l.source || l.source === 'icloud');
    const dayEvents = dayAllCal.filter((l) => l.source === 'manual' || l.source === 'gcal');

    let lessonMins = 0;
    for (const l of dayLessons) {
      const s = timeToMinutes(l.startTime);
      const e = timeToMinutes(l.endTime);
      lessonMins += s !== null && e !== null && e > s ? e - s : 90;
    }
    const lessonHours = lessonMins / 60;

    let eventMins = 0;
    for (const ev of dayEvents) {
      const s = timeToMinutes(ev.startTime);
      const e = timeToMinutes(ev.endTime);
      eventMins += s !== null && e !== null && e > s ? e - s : 60;
    }
    const eventHours = eventMins / 60;

    const dayTasks = tasks.filter((t) => t.date === date && !t.done);
    let taskMins = 0;
    for (const t of dayTasks) {
      const s = timeToMinutes(t.startTime);
      const e = timeToMinutes(t.endTime);
      taskMins += s !== null && e !== null && e > s ? e - s : 45;
    }
    const taskHours = taskMins / 60;
    const deadlinePressureHours = pressureMap[date] || 0;
    const totalHours = Number((lessonHours + eventHours + taskHours + deadlinePressureHours).toFixed(1));

    let level: DayWorkload['level'] = 'calm';
    if (totalHours >= 8.5) level = 'overload';
    else if (totalHours >= 6) level = 'busy';
    else if (totalHours >= 3.2) level = 'moderate';

    return {
      date,
      lessonHours: Number(lessonHours.toFixed(1)),
      lessonCount: dayLessons.length,
      eventHours: Number(eventHours.toFixed(1)),
      eventCount: dayEvents.length,
      taskHours: Number(taskHours.toFixed(1)),
      deadlinePressureHours: Number(deadlinePressureHours.toFixed(1)),
      totalHours,
      level,
      dueDeadlines: deadlines.filter((dl) => dl.dueDate === date && !dl.done),
    };
  });
}

export interface DayRealismReport {
  availableMins: number;
  remainingTaskMins: number;
  overloadMins: number;
  overflowTaskIds: string[];
}

/**
 * Sunsama-style Workload Realism Guard: compares remaining open task minutes on `dateIso`
 * against actual remaining free waking minutes (08:30-22:30 minus calendar events & 25m buffers).
 * Protects starred ("Главный фокус") tasks when picking trailing overflow tasks to defer.
 */
export function computeDayRealism(
  dateIso: string,
  calendarEvents: LessonBlock[],
  tasks: ScheduledTask[],
  now: Date = new Date()
): DayRealismReport {
  const DAY_START = 8 * 60 + 30;
  const DAY_END = 22 * 60 + 30;
  const CAL_BUFFER = 25;

  const isToday = dateIso === formatLocalISO(now);
  const currentMins = isToday ? now.getHours() * 60 + now.getMinutes() : 0;
  let effectiveStart = DAY_START;
  if (isToday && currentMins + 15 > effectiveStart) {
    effectiveStart = Math.ceil((currentMins + 15) / 15) * 15;
  }

  let availableMins = 0;
  if (effectiveStart < DAY_END) {
    const blocked: Array<[number, number]> = [];
    for (const ev of calendarEvents) {
      if (ev.date !== dateIso) continue;
      const s = timeToMinutes(ev.startTime);
      const e = timeToMinutes(ev.endTime);
      if (s !== null && e !== null) {
        if (e === s) continue;
        const effEnd = e < s ? 1440 : e;
        const bs = Math.max(effectiveStart, s - CAL_BUFFER);
        const be = Math.min(DAY_END, effEnd + CAL_BUFFER);
        if (be > bs) blocked.push([bs, be]);
      }
    }
    blocked.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const iv of blocked) {
      if (!merged.length || iv[0] > merged[merged.length - 1][1]) {
        merged.push([...iv]);
      } else {
        merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], iv[1]);
      }
    }
    let blockedTotal = 0;
    for (const [s, e] of merged) blockedTotal += e - s;
    availableMins = Math.max(0, DAY_END - effectiveStart - blockedTotal);
  }

  const openTasks = tasks.filter((t) => t.date === dateIso && !t.done);
  const taskDurs = openTasks.map((t) => {
    const s = timeToMinutes(t.startTime);
    const e = timeToMinutes(t.endTime);
    const dur = s !== null && e !== null && e > s ? e - s : 60;
    return { task: t, dur, sortStart: s ?? 1400 };
  });

  const remainingTaskMins = taskDurs.reduce((acc, item) => acc + item.dur, 0);
  const overloadMins = Math.max(0, remainingTaskMins - availableMins);

  const overflowTaskIds: string[] = [];
  if (overloadMins >= 30 && taskDurs.length > 0) {
    // Non-starred trailing tasks first; starred focus tasks last
    const candidates = [...taskDurs].sort((a, b) => {
      const starA = a.task.starred ? 1 : 0;
      const starB = b.task.starred ? 1 : 0;
      if (starA !== starB) return starA - starB;
      return b.sortStart - a.sortStart;
    });
    let deferred = 0;
    for (const c of candidates) {
      if (remainingTaskMins - deferred <= availableMins) break;
      overflowTaskIds.push(c.task.id);
      deferred += c.dur;
    }
  }

  return {
    availableMins,
    remainingTaskMins,
    overloadMins,
    overflowTaskIds,
  };
}

/**
 * Deterministically materializes enabled recurring routines for the given `dateIsos`,
 * skipping any instance already present in `tasks` or tombstoned in `deletedIds`.
 */
export function materializeRoutinesForDates(
  routines: RoutineRule[],
  tasks: ScheduledTask[],
  deletedIds: string[],
  dateIsos: string[],
  nowIso: string
): ScheduledTask[] {
  const existingIds = new Set(tasks.map((t) => t.id));
  const deletedSet = new Set(deletedIds);
  const created: ScheduledTask[] = [];

  for (const r of routines) {
    if (!r.enabled || !Array.isArray(r.daysOfWeek) || r.daysOfWeek.length === 0) continue;
    for (const dateIso of dateIsos) {
      const dow = parseLocalISO(dateIso).getDay();
      if (!r.daysOfWeek.includes(dow)) continue;
      const id = `tsk-rt-${r.id}-${dateIso}`;
      if (existingIds.has(id) || deletedSet.has(id)) continue;
      existingIds.add(id);
      created.push({
        id,
        title: r.title,
        tag: r.tag,
        date: dateIso,
        startTime: r.startTime,
        endTime: r.endTime,
        done: false,
        subtasks: [],
        routineId: r.id,
        icloudUid: id,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  return created;
}
