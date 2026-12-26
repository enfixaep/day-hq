import { LessonBlock } from '../types';
import { addDaysISO, formatLocalISO, parseLocalISO } from './dates';

interface RawVEvent {
  uid: string;
  summary: string;
  location?: string;
  status?: string;
  dtstartRaw: string;
  dtstartParams: string;
  dtendRaw?: string;
  dtendParams?: string;
  rrule?: string;
  exdates: string[];
  recurrenceId?: string;
}

const BYDAY_MAP: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

function unescapeICS(val: string): string {
  return val
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function parseICSDateTime(raw: string): Date | null {
  const clean = raw.trim();
  // Format: YYYYMMDDTHHMMSSZ or YYYYMMDDTHHMMSS or YYYYMMDD
  const m = clean.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const hour = m[4] ? Number(m[4]) : 0;
  const min = m[5] ? Number(m[5]) : 0;
  const sec = m[6] ? Number(m[6]) : 0;
  const isUTC = m[7] === 'Z';

  if (isUTC) {
    return new Date(Date.UTC(year, month, day, hour, min, sec));
  }
  return new Date(year, month, day, hour, min, sec);
}

function toHHMM(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Parses an iCloud / university .ics feed and expands single and recurring VEVENTs
 * into concrete LessonBlock items between [windowStartIso, windowEndIso].
 */
export function parseICSLessons(
  icsText: string,
  windowStartIso: string,
  daysAhead = 16
): LessonBlock[] {
  if (!icsText || !icsText.includes('BEGIN:VCALENDAR')) return [];

  const windowEndIso = addDaysISO(windowStartIso, daysAhead);

  // Normalize CRLF / CRR-LF / CR first, then unfold RFC 5545 folded lines
  const normalized = icsText.replace(/\r+\n/g, '\n').replace(/\r/g, '\n');
  const unfolded = normalized.replace(/\n[ \t]/g, '');
  const lines = unfolded.split('\n');

  const events: RawVEvent[] = [];
  let cur: RawVEvent | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (line === 'BEGIN:VEVENT') {
      cur = { uid: '', summary: 'Пара', dtstartRaw: '', dtstartParams: '', exdates: [] };
      continue;
    }
    if (line === 'END:VEVENT') {
      if (cur && cur.dtstartRaw) {
        events.push(cur);
      }
      cur = null;
      continue;
    }
    if (!cur) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const left = line.slice(0, colonIdx);
    const val = line.slice(colonIdx + 1);
    const semiIdx = left.indexOf(';');
    const prop = (semiIdx === -1 ? left : left.slice(0, semiIdx)).toUpperCase();
    const params = semiIdx === -1 ? '' : left.slice(semiIdx + 1);

    switch (prop) {
      case 'UID':
        cur.uid = val.trim();
        break;
      case 'SUMMARY':
        cur.summary = unescapeICS(val) || 'Пара';
        break;
      case 'LOCATION':
        cur.location = unescapeICS(val);
        break;
      case 'STATUS':
        cur.status = val.trim().toUpperCase();
        break;
      case 'DTSTART':
        cur.dtstartRaw = val.trim();
        cur.dtstartParams = params;
        break;
      case 'DTEND':
        cur.dtendRaw = val.trim();
        cur.dtendParams = params;
        break;
      case 'RRULE':
        cur.rrule = val.trim();
        break;
      case 'EXDATE':
        for (const part of val.split(',')) {
          const dt = parseICSDateTime(part);
          if (dt) cur.exdates.push(formatLocalISO(dt));
        }
        break;
      case 'RECURRENCE-ID': {
        const dt = parseICSDateTime(val);
        if (dt) cur.recurrenceId = formatLocalISO(dt);
        break;
      }
    }
  }

  // Track overridden occurrences (UID + original date)
  const overriddenKeys = new Set<string>();
  for (const ev of events) {
    if (ev.recurrenceId && ev.uid) {
      overriddenKeys.add(`${ev.uid}::${ev.recurrenceId}`);
    }
  }

  const results: LessonBlock[] = [];
  const winStart = parseLocalISO(windowStartIso);

  for (const ev of events) {
    // Skip cancelled events, self-written Day HQ events, and all-day banners
    if (ev.status === 'CANCELLED') continue;
    if (ev.uid && /@dayhq\.app$/i.test(ev.uid)) continue;
    if (!ev.dtstartRaw.includes('T')) continue;

    const startDt = parseICSDateTime(ev.dtstartRaw);
    if (!startDt) continue;
    const endDt = ev.dtendRaw
      ? parseICSDateTime(ev.dtendRaw)
      : new Date(startDt.getTime() + 90 * 60000);
    const durationMs =
      endDt && endDt.getTime() > startDt.getTime()
        ? endDt.getTime() - startDt.getTime()
        : 90 * 60000;

    const startTimeStr = toHHMM(startDt);
    const endTimeStr = toHHMM(new Date(startDt.getTime() + durationMs));

    if (!ev.rrule) {
      const dateIso = formatLocalISO(startDt);
      if (dateIso >= windowStartIso && dateIso <= windowEndIso) {
        results.push({
          id: `${ev.uid || ev.summary}-${dateIso}-${startTimeStr}`,
          title: ev.summary,
          location: ev.location,
          date: dateIso,
          startTime: startTimeStr,
          endTime: endTimeStr,
        });
      }
      continue;
    }

    // Parse RRULE (FREQ=DAILY|WEEKLY;INTERVAL=N;BYDAY=MO,WE;UNTIL=...;COUNT=...)
    const ruleParts: Record<string, string> = {};
    for (const kv of ev.rrule.split(';')) {
      const [k, v] = kv.split('=');
      if (k && v) ruleParts[k.toUpperCase()] = v.toUpperCase();
    }

    const freq = ruleParts['FREQ'];
    if (freq !== 'WEEKLY' && freq !== 'DAILY') continue;

    const interval = Math.max(1, Number(ruleParts['INTERVAL'] || '1'));
    const untilDt = ruleParts['UNTIL'] ? parseICSDateTime(ruleParts['UNTIL']) : null;
    const untilIso = untilDt ? formatLocalISO(untilDt) : '9999-12-31';
    const maxCount = ruleParts['COUNT'] ? Number(ruleParts['COUNT']) : Infinity;

    const byDays = ruleParts['BYDAY']
      ? ruleParts['BYDAY']
          .split(',')
          .map((d) => BYDAY_MAP[d.slice(-2)])
          .filter((n) => n !== undefined)
      : [startDt.getDay()];

    const originDateOnly = new Date(startDt.getFullYear(), startDt.getMonth(), startDt.getDate());
    // Monday-anchored week start for clean biweekly INTERVAL=2 calculation
    const originMondayOffset = (originDateOnly.getDay() + 6) % 7;
    const originWeekMonday = new Date(originDateOnly);
    originWeekMonday.setDate(originWeekMonday.getDate() - originMondayOffset);

    let count = 0;
    const scanStart = originDateOnly < winStart && maxCount === Infinity ? winStart : originDateOnly;
    const cursor = new Date(scanStart);
    const maxScan = parseLocalISO(windowEndIso);

    while (cursor <= maxScan) {
      const curIso = formatLocalISO(cursor);
      if (curIso > untilIso) break;
      if (cursor >= originDateOnly) {
        let matches = false;
        if (freq === 'DAILY') {
          const diffDays = Math.round((cursor.getTime() - originDateOnly.getTime()) / 86400000);
          matches = diffDays >= 0 && diffDays % interval === 0;
        } else if (freq === 'WEEKLY') {
          if (byDays.includes(cursor.getDay())) {
            const curMonday = new Date(cursor);
            curMonday.setDate(curMonday.getDate() - ((cursor.getDay() + 6) % 7));
            const diffWeeks = Math.round(
              (curMonday.getTime() - originWeekMonday.getTime()) / (7 * 86400000)
            );
            matches = diffWeeks >= 0 && diffWeeks % interval === 0;
          }
        }

        if (matches) {
          count++;
          if (count > maxCount) break;

          const excluded =
            ev.exdates.includes(curIso) ||
            (ev.uid ? overriddenKeys.has(`${ev.uid}::${curIso}`) : false);

          if (!excluded && curIso >= windowStartIso && curIso <= windowEndIso) {
            results.push({
              id: `${ev.uid || ev.summary}-${curIso}-${startTimeStr}`,
              title: ev.summary,
              location: ev.location,
              date: curIso,
              startTime: startTimeStr,
              endTime: endTimeStr,
            });
          }
        }
      }
      cursor.setDate(cursor.getDate() + 1);
    }
  }

  results.sort((a, b) =>
    a.date === b.date ? a.startTime.localeCompare(b.startTime) : a.date.localeCompare(b.date)
  );
  return results;
}
