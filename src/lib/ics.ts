import { LessonBlock } from '../types';
import { addDaysISO, parseLocalISO } from './dates';
import { PLANNER_TZ_OFFSET_MINS } from '../core/contracts';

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

/** Fixed standard offsets (minutes from UTC) for common TZIDs when Intl isn't exact */
const KNOWN_TZ_OFFSETS: Record<string, number> = {
  'UTC': 0,
  'ETC/UTC': 0,
  'GMT': 0,
  'ASIA/QYZYLORDA': 300,
  'ASIA/ALMATY': 300,
  'ASIA/AQTOBE': 300,
  'ASIA/AQTAY': 300,
  'ASIA/ORAL': 300,
  'ASIA/TASHKENT': 300,
  'ASIA/YEKATERINBURG': 300,
  'EUROPE/MOSCOW': 180,
  'EUROPE/MINSK': 180,
  'EUROPE/ISTANBUL': 180,
  'ASIA/DUBAI': 240,
  'ASIA/BISHKEK': 360,
  'ASIA/NOVOSIBIRSK': 420,
};

function unescapeICS(val: string): string {
  return val
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function extractTzid(params: string): string | null {
  if (!params) return null;
  const m = params.match(/(?:^|;)TZID=([^;]+)/i);
  return m ? m[1].replace(/^"|"$/g, '').trim() : null;
}

function getTzOffsetMins(tzid: string, utcGuessMs: number): number | null {
  const upper = tzid.toUpperCase();
  if (upper in KNOWN_TZ_OFFSETS) return KNOWN_TZ_OFFSETS[upper];
  try {
    const dt = new Date(utcGuessMs);
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tzid,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const parts = Object.fromEntries(fmt.formatToParts(dt).map((p) => [p.type, p.value]));
    const asUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour === '24' ? '0' : parts.hour),
      Number(parts.minute),
      Number(parts.second)
    );
    return Math.round((asUtc - utcGuessMs) / 60000);
  } catch {
    return null;
  }
}

interface PlannerDateTime {
  dateIso: string; // YYYY-MM-DD in Asia/Qyzylorda (UTC+5)
  mins: number;    // 0..1439 in Asia/Qyzylorda
  utcMs: number;   // absolute epoch ms
}

function fromUtcMsToPlanner(utcMs: number): PlannerDateTime {
  const shifted = new Date(utcMs + PLANNER_TZ_OFFSET_MINS * 60000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = shifted.getUTCHours();
  const mm = shifted.getUTCMinutes();
  return {
    dateIso: `${y}-${m}-${d}`,
    mins: hh * 60 + mm,
    utcMs,
  };
}

function parseICSDateTime(raw: string, params = ''): PlannerDateTime | null {
  const clean = raw.trim();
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
    return fromUtcMsToPlanner(Date.UTC(year, month, day, hour, min, sec));
  }

  const tzid = extractTzid(params);
  if (tzid) {
    const naiveUtc = Date.UTC(year, month, day, hour, min, sec);
    const offset = getTzOffsetMins(tzid, naiveUtc);
    if (offset !== null) {
      return fromUtcMsToPlanner(naiveUtc - offset * 60000);
    }
  }

  // Floating local time -> interpreted directly in planner timezone (Asia/Qyzylorda, UTC+5)
  const naiveUtc = Date.UTC(year, month, day, hour, min, sec);
  return fromUtcMsToPlanner(naiveUtc - PLANNER_TZ_OFFSET_MINS * 60000);
}

function minsToHHMM(mins: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, mins));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatUtcDateISO(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseDateOnlyUtc(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

/**
 * Parses an iCloud / university .ics feed and expands single and recurring VEVENTs
 * into concrete LessonBlock items between [windowStartIso, windowEndIso] in Asia/Qyzylorda.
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
          const dt = parseICSDateTime(part, params);
          if (dt) cur.exdates.push(dt.dateIso);
        }
        break;
      case 'RECURRENCE-ID': {
        const dt = parseICSDateTime(val, params);
        if (dt) cur.recurrenceId = dt.dateIso;
        break;
      }
    }
  }

  // Track overridden occurrences (UID + original date) — including CANCELLED overrides!
  const overriddenKeys = new Set<string>();
  for (const ev of events) {
    if (ev.recurrenceId && ev.uid) {
      overriddenKeys.add(`${ev.uid}::${ev.recurrenceId}`);
    }
  }

  const results: LessonBlock[] = [];
  const winStart = parseDateOnlyUtc(windowStartIso);
  const maxScan = parseDateOnlyUtc(windowEndIso);
  // Keep parseLocalISO referenced if needed by callers
  void parseLocalISO;

  for (const ev of events) {
    if (ev.status === 'CANCELLED') continue;
    if (ev.uid && /@dayhq\.app$/i.test(ev.uid)) continue;
    if (!ev.dtstartRaw.includes('T')) continue;

    const startDt = parseICSDateTime(ev.dtstartRaw, ev.dtstartParams);
    if (!startDt) continue;
    const endDt = ev.dtendRaw ? parseICSDateTime(ev.dtendRaw, ev.dtendParams || '') : null;
    const durationMins =
      endDt && endDt.utcMs > startDt.utcMs
        ? Math.round((endDt.utcMs - startDt.utcMs) / 60000)
        : 90;

    const startTimeStr = minsToHHMM(startDt.mins);
    const endTimeStr = minsToHHMM(Math.min(23 * 60 + 59, startDt.mins + durationMins));

    if (!ev.rrule) {
      const dateIso = startDt.dateIso;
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

    const ruleParts: Record<string, string> = {};
    for (const kv of ev.rrule.split(';')) {
      const [k, v] = kv.split('=');
      if (k && v) ruleParts[k.toUpperCase()] = v.toUpperCase();
    }

    const freq = ruleParts['FREQ'];
    if (freq !== 'WEEKLY' && freq !== 'DAILY') continue;

    const interval = Math.max(1, Number(ruleParts['INTERVAL'] || '1'));
    const untilDt = ruleParts['UNTIL'] ? parseICSDateTime(ruleParts['UNTIL']) : null;
    const untilIso = untilDt ? untilDt.dateIso : '9999-12-31';
    const maxCount = ruleParts['COUNT'] ? Number(ruleParts['COUNT']) : Infinity;

    const originDateOnly = parseDateOnlyUtc(startDt.dateIso);
    const byDays = ruleParts['BYDAY']
      ? ruleParts['BYDAY']
          .split(',')
          .map((d) => BYDAY_MAP[d.slice(-2)])
          .filter((n) => n !== undefined)
      : [originDateOnly.getUTCDay()];

    const originMondayOffset = (originDateOnly.getUTCDay() + 6) % 7;
    const originWeekMonday = new Date(originDateOnly.getTime() - originMondayOffset * 86400000);

    let count = 0;
    const scanStart =
      originDateOnly < winStart && maxCount === Infinity ? winStart : originDateOnly;
    const cursor = new Date(scanStart.getTime());

    while (cursor <= maxScan) {
      const curIso = formatUtcDateISO(cursor);
      if (curIso > untilIso) break;
      if (cursor >= originDateOnly) {
        let matches = false;
        if (freq === 'DAILY') {
          const diffDays = Math.round((cursor.getTime() - originDateOnly.getTime()) / 86400000);
          matches = diffDays >= 0 && diffDays % interval === 0;
        } else if (freq === 'WEEKLY') {
          if (byDays.includes(cursor.getUTCDay())) {
            const curMondayMs = cursor.getTime() - ((cursor.getUTCDay() + 6) % 7) * 86400000;
            const diffWeeks = Math.round(
              (curMondayMs - originWeekMonday.getTime()) / (7 * 86400000)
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
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  }

  results.sort((a, b) =>
    a.date === b.date ? a.startTime.localeCompare(b.startTime) : a.date.localeCompare(b.date)
  );
  return results;
}
