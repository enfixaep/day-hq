import { DeadlineItem, DeadlineSize, LessonBlock, ScheduledTask } from '../types';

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
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm)) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function minutesToTime(mins: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(mins)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Finds the next clean free window of `durationMins` (default 60m) on `dateIso`
 * that NEVER overlaps university lessons (with a 25-min travel/break buffer around lessons)
 * and avoids already scheduled tasks (with a 10-min breathing gap).
 */
export function findSmartSlotForDay(
  dateIso: string,
  lessons: LessonBlock[],
  tasks: ScheduledTask[],
  durationMins = 60
): { startTime: string; endTime: string } {
  const LESSON_BUFFER = 25;
  const TASK_BUFFER = 10;

  const now = new Date();
  const isToday = dateIso === formatLocalISO(now);
  const currentMins = isToday ? now.getHours() * 60 + now.getMinutes() : 0;

  // Planning day bounds: 08:30 to 22:00
  let earliest = 8 * 60 + 30;
  if (isToday && currentMins + 15 > earliest) {
    // Round up to next 15-min mark
    earliest = Math.ceil((currentMins + 15) / 15) * 15;
  }
  const latestEnd = 22 * 60 + 30;

  const blocked: Array<[number, number]> = [];

  for (const l of lessons) {
    if (l.date !== dateIso) continue;
    const s = timeToMinutes(l.startTime);
    const e = timeToMinutes(l.endTime);
    if (s !== null && e !== null) {
      blocked.push([Math.max(0, s - LESSON_BUFFER), e + LESSON_BUFFER]);
    }
  }

  for (const t of tasks) {
    if (t.date !== dateIso || t.done) continue;
    const s = timeToMinutes(t.startTime);
    const e = timeToMinutes(t.endTime);
    if (s !== null && e !== null) {
      blocked.push([s, e + TASK_BUFFER]);
    }
  }

  blocked.sort((a, b) => a[0] - b[0]);

  // Merge overlapping blocked intervals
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
    if (candidate + durationMins <= bStart) {
      // Check that if this gap sits between two blocks, the raw window is >= 60 min
      return {
        startTime: minutesToTime(candidate),
        endTime: minutesToTime(candidate + durationMins),
      };
    }
    if (candidate < bEnd) {
      // Snap to 15-min grid after blocked interval
      candidate = Math.ceil(bEnd / 15) * 15;
    }
  }

  if (candidate + durationMins <= latestEnd) {
    return {
      startTime: minutesToTime(candidate),
      endTime: minutesToTime(candidate + durationMins),
    };
  }

  // Fallback evening slot if day is packed
  return { startTime: '20:00', endTime: '21:00' };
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
  taskHours: number;
  deadlinePressureHours: number;
  totalHours: number;
  level: 'calm' | 'moderate' | 'busy' | 'overload';
  dueDeadlines: DeadlineItem[];
}

/**
 * Computes 14-day workload combining university classes, scheduled tasks,
 * and backward-distributed remaining effort from upcoming deadlines.
 */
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
    const dayLessons = lessons.filter((l) => l.date === date);
    let lessonMins = 0;
    for (const l of dayLessons) {
      const s = timeToMinutes(l.startTime);
      const e = timeToMinutes(l.endTime);
      lessonMins += s !== null && e !== null && e > s ? e - s : 90;
    }
    const lessonHours = lessonMins / 60;

    const dayTasks = tasks.filter((t) => t.date === date && !t.done);
    let taskMins = 0;
    for (const t of dayTasks) {
      const s = timeToMinutes(t.startTime);
      const e = timeToMinutes(t.endTime);
      taskMins += s !== null && e !== null && e > s ? e - s : 45;
    }
    const taskHours = taskMins / 60;
    const deadlinePressureHours = pressureMap[date] || 0;
    const totalHours = Number((lessonHours + taskHours + deadlinePressureHours).toFixed(1));

    let level: DayWorkload['level'] = 'calm';
    if (totalHours >= 8.5) level = 'overload';
    else if (totalHours >= 6) level = 'busy';
    else if (totalHours >= 3.2) level = 'moderate';

    return {
      date,
      lessonHours: Number(lessonHours.toFixed(1)),
      lessonCount: dayLessons.length,
      taskHours: Number(taskHours.toFixed(1)),
      deadlinePressureHours: Number(deadlinePressureHours.toFixed(1)),
      totalHours,
      level,
      dueDeadlines: deadlines.filter((dl) => dl.dueDate === date && !dl.done),
    };
  });
}
