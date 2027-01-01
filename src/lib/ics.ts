import { LessonBlock } from '../types';
import { addDaysISO, parseLocalISO } from './dates';
import { PLANNER_TZ_OFFSET_MINS } from '../core/contracts';

export const DEFAULT_ICS_HORIZON_DAYS = 62;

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
  exdateUtcMs: number[];
  recurrenceId?: string;
  recurrenceUtcMs?: number;
}

interface WallClockParts {
  y: number;
  m: number; // 1..12
  d: number; // 1..31
  hr: number;
  mn: number;
  sc: number;
  isUTC: boolean;
  isDateOnly: boolean;
  tzid: string | null;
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

/** Canonical IANA aliases for common Windows TZIDs and legacy typos */
const TZ_ALIASES: Record<string, string> = {
  'RUSSIAN STANDARD TIME': 'Europe/Moscow',
  'WEST ASIA STANDARD TIME': 'Asia/Qyzylorda',
  'CENTRAL ASIA STANDARD TIME': 'Asia/Almaty',
  'EASTERN STANDARD TIME': 'America/New_York',
  'CENTRAL STANDARD TIME': 'America/Chicago',
  'MOUNTAIN STANDARD TIME': 'America/Denver',
  'PACIFIC STANDARD TIME': 'America/Los_Angeles',
  'GMT STANDARD TIME': 'Europe/London',
  'W. EUROPE STANDARD TIME': 'Europe/Berlin',
  'CENTRAL EUROPEAN STANDARD TIME': 'Europe/Warsaw',
  'FLE STANDARD TIME': 'Europe/Kyiv',
  'TURKEY STANDARD TIME': 'Europe/Istanbul',
  'ARABIAN STANDARD TIME': 'Asia/Dubai',
  'EKATERINBURG STANDARD TIME': 'Asia/Yekaterinburg',
  'N. CENTRAL ASIA STANDARD TIME': 'Asia/Novosibirsk',
  'ASIA/AQTAY': 'Asia/Aqtau',
};

/** Fallback standard offsets (minutes from UTC) only when Intl.DateTimeFormat throws */
const FALLBACK_TZ_OFFSETS: Record<string, number> = {
  UTC: 0,
  'ETC/UTC': 0,
  GMT: 0,
  'ASIA/QYZYLORDA': 300,
  'ASIA/ALMATY': 300,
  'ASIA/AQTOBE': 300,
  'ASIA/AQTAU': 300,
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
    .replace(/\\([\\,;nN])/g, (_, ch: string) => (ch === 'n' || ch === 'N' ? ' ' : ch))
    .trim();
}

function extractTzid(params: string): string | null {
  if (!params) return null;
  const m = params.match(/(?:^|;)TZID=([^;]+)/i);
  return m ? m[1].replace(/^"|"$/g, '').trim() : null;
}

function getTzOffsetMins(tzid: string, utcMs: number): number | null {
  const upper = tzid.toUpperCase();
  if (upper === 'UTC' || upper === 'ETC/UTC' || upper === 'GMT') return 0;
  const canonical = TZ_ALIASES[upper] || tzid;
  const canonicalUpper = canonical.toUpperCase();
  try {
    const dt = new Date(utcMs);
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: canonical,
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
    return Math.round((asUtc - utcMs) / 60000);
  } catch {
    if (canonicalUpper in FALLBACK_TZ_OFFSETS) return FALLBACK_TZ_OFFSETS[canonicalUpper];
    if (upper in FALLBACK_TZ_OFFSETS) return FALLBACK_TZ_OFFSETS[upper];
    return null;
  }
}

function wallClockToUtcMs(
  y: number,
  m: number,
  d: number,
  hr: number,
  mn: number,
  sc: number,
  isUTC: boolean,
  tzid: string | null
): number {
  const naiveUtc = Date.UTC(y, m - 1, d, hr, mn, sc);
  if (isUTC) return naiveUtc;
  if (tzid) {
    const off1 = getTzOffsetMins(tzid, naiveUtc);
    if (off1 !== null) {
      const utc1 = naiveUtc - off1 * 60000;
      const off2 = getTzOffsetMins(tzid, utc1);
      return naiveUtc - (off2 !== null ? off2 : off1) * 60000;
    }
  }
  return naiveUtc - PLANNER_TZ_OFFSET_MINS * 60000;
}

function parseWallClock(raw: string, params = ''): WallClockParts | null {
  const clean = raw.trim();
  const m = clean.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const isDateOnly = !m[4];
  return {
    y: Number(m[1]),
    m: Number(m[2]),
    d: Number(m[3]),
    hr: m[4] ? Number(m[4]) : 0,
    mn: m[5] ? Number(m[5]) : 0,
    sc: m[6] ? Number(m[6]) : 0,
    isUTC: m[7] === 'Z',
    isDateOnly,
    tzid: extractTzid(params),
  };
}

interface PlannerDateTime {
  dateIso: string; // YYYY-MM-DD in Asia/Qyzylorda (UTC+5)
  mins: number;    // 0..1439 in Asia/Qyzylorda
  utcMs: number;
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
  const wc = parseWallClock(raw, params);
  if (!wc) return null;
  const utcMs = wallClockToUtcMs(wc.y, wc.m, wc.d, wc.hr, wc.mn, wc.sc, wc.isUTC, wc.tzid);
  return fromUtcMsToPlanner(utcMs);
}

function minsToHHMM(mins: number): string {
  if (mins === 1440) return '24:00';
  const clamped = Math.max(0, Math.min(23 * 60 + 59, mins));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function parseDateOnlyUtc(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

function emitIntervalSegments(
  results: LessonBlock[],
  ev: RawVEvent,
  startUtcMs: number,
  endUtcMs: number,
  windowStartIso: string,
  windowEndIso: string
): void {
  const s = fromUtcMsToPlanner(startUtcMs);
  const e = fromUtcMsToPlanner(endUtcMs);
  const baseId = `${ev.uid || ev.summary}-${s.dateIso}-${minsToHHMM(s.mins)}`;

  if (e.dateIso === s.dateIso) {
    if (s.dateIso >= windowStartIso && s.dateIso <= windowEndIso) {
      results.push({
        id: baseId,
        title: ev.summary,
        location: ev.location,
        date: s.dateIso,
        startTime: minsToHHMM(s.mins),
        endTime: minsToHHMM(e.mins),
        sourceUid: ev.uid || undefined,
      });
    }
    return;
  }

  // Overnight / multi-day interval: split across calendar days without losing 1 min at 23:59 (C4)
  let curDate = s.dateIso;
  let segIdx = 0;
  while (curDate <= e.dateIso) {
    let segStart: string;
    let segEnd: string;
    if (curDate === s.dateIso) {
      segStart = minsToHHMM(s.mins);
      segEnd = '24:00';
    } else if (curDate === e.dateIso) {
      if (e.mins === 0) break; // Ended strictly at 00:00 — no 0-min segment on next day
      segStart = '00:00';
      segEnd = minsToHHMM(e.mins);
    } else {
      segStart = '00:00';
      segEnd = '24:00';
    }
    if (curDate >= windowStartIso && curDate <= windowEndIso) {
      results.push({
        id: segIdx === 0 ? baseId : `${baseId}-cont-${curDate}`,
        title: ev.summary,
        location: ev.location,
        date: curDate,
        startTime: segStart,
        endTime: segEnd,
        sourceUid: ev.uid || undefined,
        isContinuation: segIdx > 0 ? true : undefined,
      });
    }
    segIdx++;
    curDate = addDaysISO(curDate, 1);
  }
}

/**
 * Parses an iCloud / university .ics feed and expands single and recurring VEVENTs
 * into concrete LessonBlock items between [windowStartIso, windowEndIso] in Asia/Qyzylorda.
 */
export function parseICSLessons(
  icsText: string,
  windowStartIso: string,
  daysAhead = DEFAULT_ICS_HORIZON_DAYS
): LessonBlock[] {
  if (!icsText || !icsText.includes('BEGIN:VCALENDAR')) return [];

  const windowEndIso = addDaysISO(windowStartIso, daysAhead);

  const normalized = icsText.replace(/\r+\n/g, '\n').replace(/\r/g, '\n');
  const unfolded = normalized.replace(/\n[ \t]/g, '');
  const lines = unfolded.split('\n');

  const events: RawVEvent[] = [];
  let cur: RawVEvent | null = null;

  let inValarm = false;
  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (line === 'BEGIN:VEVENT') {
      inValarm = false;
      cur = { uid: '', summary: 'Пара', dtstartRaw: '', dtstartParams: '', exdates: [], exdateUtcMs: [] };
      continue;
    }
    if (line === 'END:VEVENT') {
      inValarm = false;
      if (cur && cur.dtstartRaw) {
        events.push(cur);
      }
      cur = null;
      continue;
    }
    if (line === 'BEGIN:VALARM') {
      if (cur) inValarm = true;
      continue;
    }
    if (line === 'END:VALARM') {
      inValarm = false;
      continue;
    }
    if (!cur || inValarm) continue;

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
      case 'EXDATE': {
        const isValueDate = /(?:^|;)VALUE=DATE(?:$|;)/i.test(params);
        for (const part of val.split(',')) {
          const wc = parseWallClock(part, params);
          if (!wc) continue;
          if (wc.isDateOnly || isValueDate) {
            const iso = `${String(wc.y).padStart(4, '0')}-${String(wc.m).padStart(2, '0')}-${String(wc.d).padStart(2, '0')}`;
            cur.exdates.push(iso);
          } else {
            const dt = parseICSDateTime(part, params);
            if (dt) {
              cur.exdates.push(dt.dateIso);
              cur.exdateUtcMs.push(dt.utcMs);
            }
          }
        }
        break;
      }
      case 'RECURRENCE-ID': {
        const dt = parseICSDateTime(val, params);
        if (dt) {
          cur.recurrenceId = dt.dateIso;
          cur.recurrenceUtcMs = dt.utcMs;
        }
        break;
      }
    }
  }

  // Track overridden occurrences (UID + original date or exact UTC instant) — including CANCELLED overrides!
  const overriddenKeys = new Set<string>();
  const overriddenUtc = new Set<string>();
  for (const ev of events) {
    if (ev.uid && ev.recurrenceId) {
      overriddenKeys.add(`${ev.uid}::${ev.recurrenceId}`);
    }
    if (ev.uid && typeof ev.recurrenceUtcMs === 'number') {
      overriddenUtc.add(`${ev.uid}::${ev.recurrenceUtcMs}`);
    }
  }

  const results: LessonBlock[] = [];
  // Scan 1 day before windowStart for overnight events spilling into windowStart, and 1 day after for TZ shifts
  const winStartMinus1 = parseDateOnlyUtc(addDaysISO(windowStartIso, -1));
  const maxScan = parseDateOnlyUtc(addDaysISO(windowEndIso, 1));
  void parseLocalISO;

  for (const ev of events) {
    if (ev.status === 'CANCELLED') continue;
    if (ev.uid && /@dayhq\.app$/i.test(ev.uid)) continue;
    if (!ev.dtstartRaw.includes('T')) continue;

    const startWc = parseWallClock(ev.dtstartRaw, ev.dtstartParams);
    if (!startWc) continue;
    const startUtcMs = wallClockToUtcMs(
      startWc.y,
      startWc.m,
      startWc.d,
      startWc.hr,
      startWc.mn,
      startWc.sc,
      startWc.isUTC,
      startWc.tzid
    );
    const endDt = ev.dtendRaw ? parseICSDateTime(ev.dtendRaw, ev.dtendParams || '') : null;
    const durationMs =
      endDt && endDt.utcMs >= startUtcMs ? endDt.utcMs - startUtcMs : 90 * 60000;

    if (!ev.rrule || ev.recurrenceId) {
      emitIntervalSegments(results, ev, startUtcMs, startUtcMs + durationMs, windowStartIso, windowEndIso);
      continue;
    }

    const ruleParts: Record<string, string> = {};
    for (const kv of ev.rrule.split(';')) {
      const [k, v] = kv.split('=');
      if (k && v) ruleParts[k.toUpperCase()] = v.toUpperCase();
    }

    const freq = ruleParts['FREQ'];
    if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') {
      continue;
    }

    const interval = Math.max(1, Number(ruleParts['INTERVAL'] || '1'));
    let untilUtcMs = Infinity;
    if (ruleParts['UNTIL']) {
      const uWc = parseWallClock(ruleParts['UNTIL'], ev.dtstartParams);
      if (uWc) {
        untilUtcMs = uWc.isDateOnly
          ? wallClockToUtcMs(uWc.y, uWc.m, uWc.d, 23, 59, 59, uWc.isUTC, uWc.tzid)
          : wallClockToUtcMs(uWc.y, uWc.m, uWc.d, uWc.hr, uWc.mn, uWc.sc, uWc.isUTC, uWc.tzid);
      }
    }
    const maxCount = ruleParts['COUNT'] ? Number(ruleParts['COUNT']) : Infinity;

    const originDateOnly = new Date(Date.UTC(startWc.y, startWc.m - 1, startWc.d));
    const hasByDay = Boolean(ruleParts['BYDAY']);
    const byDaySpecs = hasByDay
      ? ruleParts['BYDAY']
          .split(',')
          .map((token) => {
            const m = token.trim().match(/^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/);
            if (!m) return null;
            return { ord: m[1] ? Number(m[1]) : null, dow: BYDAY_MAP[m[2]] };
          })
          .filter((x): x is { ord: number | null; dow: number } => x !== null)
      : [];
    const byDays = hasByDay
      ? byDaySpecs.map((s) => s.dow)
      : [originDateOnly.getUTCDay()];
    const byMonthDays = ruleParts['BYMONTHDAY']
      ? ruleParts['BYMONTHDAY']
          .split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n !== 0)
      : [];

    const originMondayOffset = (originDateOnly.getUTCDay() + 6) % 7;
    const originWeekMonday = new Date(originDateOnly.getTime() - originMondayOffset * 86400000);

    let count = 0;
    const durLookbackDays = Math.min(366, Math.max(1, Math.ceil(Math.max(0, durationMs) / 86400000) + 1));
    const winStartLookback = new Date(winStartMinus1.getTime() - (durLookbackDays - 1) * 86400000);
    const scanStart =
      originDateOnly < winStartLookback && maxCount === Infinity ? winStartLookback : originDateOnly;
    const cursor = new Date(scanStart.getTime());

    while (cursor <= maxScan) {
      if (cursor >= originDateOnly) {
        let matches = false;
        const cy = cursor.getUTCFullYear();
        const cm = cursor.getUTCMonth() + 1;
        const cd = cursor.getUTCDate();
        const cdow = cursor.getUTCDay();

        if (freq === 'DAILY') {
          const diffDays = Math.round((cursor.getTime() - originDateOnly.getTime()) / 86400000);
          matches = diffDays >= 0 && diffDays % interval === 0 && (!hasByDay || byDays.includes(cdow));
        } else if (freq === 'WEEKLY') {
          if (byDays.includes(cdow)) {
            const curMondayMs = cursor.getTime() - ((cdow + 6) % 7) * 86400000;
            const diffWeeks = Math.round(
              (curMondayMs - originWeekMonday.getTime()) / (7 * 86400000)
            );
            matches = diffWeeks >= 0 && diffWeeks % interval === 0;
          }
        } else if (freq === 'MONTHLY') {
          const monthsDiff = (cy - startWc.y) * 12 + (cm - startWc.m);
          if (monthsDiff >= 0 && monthsDiff % interval === 0) {
            const dim = new Date(Date.UTC(cy, cm, 0)).getUTCDate();
            if (byMonthDays.length > 0) {
              matches = byMonthDays.some((d) => (d > 0 ? cd === d : dim + 1 + d === cd));
            } else if (hasByDay && byDaySpecs.length > 0) {
              matches = byDaySpecs.some((spec) => {
                if (spec.dow !== cdow) return false;
                if (spec.ord === null) return true;
                if (spec.ord > 0) return Math.floor((cd - 1) / 7) + 1 === spec.ord;
                return Math.floor((dim - cd) / 7) + 1 === -spec.ord;
              });
            } else {
              matches = cd === startWc.d;
            }
          }
        } else if (freq === 'YEARLY') {
          const yearsDiff = cy - startWc.y;
          matches = yearsDiff >= 0 && yearsDiff % interval === 0 && cm === startWc.m && cd === startWc.d;
        }

        if (matches) {
          // Resolve EACH occurrence in source TZ for exact DST offset (C3)
          const occStartUtcMs = wallClockToUtcMs(
            cy,
            cm,
            cd,
            startWc.hr,
            startWc.mn,
            startWc.sc,
            startWc.isUTC,
            startWc.tzid
          );
          if (occStartUtcMs > untilUtcMs) break;
          count++;
          if (count > maxCount) break;

          const occPlanner = fromUtcMsToPlanner(occStartUtcMs);
          const excluded =
            ev.exdateUtcMs.includes(occStartUtcMs) ||
            ev.exdates.includes(occPlanner.dateIso) ||
            (ev.uid
              ? overriddenUtc.has(`${ev.uid}::${occStartUtcMs}`) ||
                overriddenKeys.has(`${ev.uid}::${occPlanner.dateIso}`)
              : false);

          if (!excluded) {
            emitIntervalSegments(
              results,
              ev,
              occStartUtcMs,
              occStartUtcMs + durationMs,
              windowStartIso,
              windowEndIso
            );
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
