import { TaskTag } from '../types';
import { addDaysISO, minutesToTime, todayISO } from './dates';

export function detectRussianTag(text: string, fallback: TaskTag = 'Учёба'): TaskTag {
  const low = text.toLowerCase();
  if (/(?:^|\s)#зал(?=$|\s)/i.test(low) || /трениров|спорт|бег/.test(low)) return 'Зал';
  if (
    /(?:^|\s)#личное(?=$|\s)/i.test(low) ||
    /стриж|подстрич|пострич|врач|стоматолог|встреч|друз|кино/.test(low)
  ) {
    return 'Личное';
  }
  if (/(?:^|\s)#быт(?=$|\s)/i.test(low) || /купить|магазин|уборк|аптек/.test(low)) return 'Быт';
  return fallback;
}

// Note: JS \b only works on ASCII [a-zA-Z0-9_], NEVER on Cyrillic! Always use (?:^|[\s,;(]) and (?=$|[\s,;.!?)])
const B_START = '(?:^|[\\s,;(])';
const B_END = '(?=$|[\\s,;.!?)])';

export interface ParsedRussianTask {
  title: string;
  tag: TaskTag;
  date?: string;
  startTime?: string;
  endTime?: string;
  needsTimeClarification?: boolean;
}

export function parseNaturalRussianTask(
  rawText: string,
  createdAtIso?: string,
  fallbackTag: TaskTag = 'Учёба'
): ParsedRussianTask {
  const text = rawText.trim();
  const low = text.toLowerCase();
  const today = todayISO();

  const reTomorrow = new RegExp(`${B_START}завтра${B_END}`, 'i');
  const reDayAfter = new RegExp(`${B_START}послезавтра${B_END}`, 'i');
  const reToday = new RegExp(`${B_START}сегодня${B_END}`, 'i');

  let refIso = today;
  if (createdAtIso) {
    const cDt = new Date(createdAtIso);
    if (!Number.isNaN(cDt.getTime())) {
      const y = cDt.getFullYear();
      const m = String(cDt.getMonth() + 1).padStart(2, '0');
      const d = String(cDt.getDate()).padStart(2, '0');
      refIso = `${y}-${m}-${d}`;
      if (cDt.getHours() < 5 && reTomorrow.test(low)) {
        refIso = addDaysISO(refIso, -1);
      }
    }
  }

  let date: string | undefined;
  let targetIsToday = true;
  if (reDayAfter.test(low)) {
    date = addDaysISO(refIso, 2);
    targetIsToday = false;
  } else if (reTomorrow.test(low)) {
    date = addDaysISO(refIso, 1);
    targetIsToday = false;
  } else if (reToday.test(low)) {
    date = refIso;
    targetIsToday = true;
  }

  let nowHour = new Date().getHours();
  let nowMin = new Date().getMinutes();
  let hasRefClock = false;
  if (createdAtIso) {
    const cDt = new Date(createdAtIso);
    if (!Number.isNaN(cDt.getTime())) {
      try {
        const parts = Object.fromEntries(
          new Intl.DateTimeFormat('en-US', {
            timeZone: 'Asia/Qyzylorda',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })
            .formatToParts(cDt)
            .map((p) => [p.type, p.value])
        );
        const hrNum = parts.hour === '24' ? 0 : Number(parts.hour);
        const minNum = Number(parts.minute);
        if (Number.isFinite(hrNum) && Number.isFinite(minNum)) {
          nowHour = hrNum;
          nowMin = minNum;
        } else {
          nowHour = cDt.getHours();
          nowMin = cDt.getMinutes();
        }
      } catch {
        nowHour = cDt.getHours();
        nowMin = cDt.getMinutes();
      }
      hasRefClock = true;
    }
  }
  const nowMins = nowHour * 60 + nowMin;

  const isMorning = /(?:^|[\s,;(])утр(?:ом|а)(?=$|[\s,;.!?)])/i.test(low);
  const isDay = /(?:^|[\s,;(])дн(?:ём|ем|я)(?=$|[\s,;.!?)])/i.test(low);
  const isEvening = /(?:^|[\s,;(])вечер(?:ом|а)(?=$|[\s,;.!?)])/i.test(low);
  const isNight = /(?:^|[\s,;(])ноч(?:ью|и)(?=$|[\s,;.!?)])/i.test(low);
  const isNow = /(?:^|[\s,;(])сейчас(?=$|[\s,;.!?)])/i.test(low);

  // Explicit duration hint ("на 2 часа", "на полчаса", "на 40 мин")
  let explicitDurMins: number | null = null;
  const durMatch = low.match(
    /(?:^|[\s,;(])на\s+(полтора\s+часа|полчаса|час|(\d+(?:[.,]\d+)?)\s*(ч(?:ас(?:а|ов)?)?|мин(?:ут[уы]?)?))(?=$|[\s,;.!?)])/i
  );
  if (durMatch) {
    const rawDur = durMatch[1].toLowerCase();
    if (rawDur.startsWith('полтора')) explicitDurMins = 90;
    else if (rawDur.startsWith('полчаса')) explicitDurMins = 30;
    else if (rawDur === 'час') explicitDurMins = 60;
    else if (durMatch[2] && durMatch[3]) {
      const val = Number(durMatch[2].replace(',', '.'));
      const isHours = durMatch[3].startsWith('ч');
      if (Number.isFinite(val) && val > 0) {
        explicitDurMins = Math.max(15, Math.min(360, Math.round(isHours ? val * 60 : val)));
      }
    }
  }

  let startTime: string | undefined;
  let endTime: string | undefined;
  let needsTimeClarification = false;

  const rangeMatch = low.match(
    /(?:(?:^|\s)с\s+)?(\d{1,2})(?:[:.\s](\d{2}))?\s*(?:до|[-–—])\s*(\d{1,2})(?:[:.\s](\d{2}))?(?=$|[\s,;.!?)])/
  );
  if (rangeMatch && (/(?:^|\s)с\s+\d/.test(low) || low.includes(':'))) {
    const rawH1 = rangeMatch[1];
    const rawH2 = rangeMatch[3];
    const hasLeadingZero1 = /^0\d$/.test(rawH1);
    let h1 = Number(rawH1);
    const m1 = rangeMatch[2] ? Number(rangeMatch[2]) : 0;
    let h2 = Number(rawH2);
    const m2 = rangeMatch[4] ? Number(rangeMatch[4]) : 0;

    if (h1 <= 23 && m1 <= 59 && (h2 <= 23 || (h2 === 24 && m2 === 0)) && m2 <= 59) {
      let startMins = h1 * 60 + m1;
      let endMins = h2 === 24 ? 23 * 60 + 59 : h2 * 60 + m2;

      if (isEvening && !isMorning && !hasLeadingZero1) {
        if (h1 >= 1 && h1 <= 11) h1 += 12;
        startMins = h1 * 60 + m1;
        if (h2 === 12 && h1 >= 13) endMins = 23 * 60 + 59;
        else if (h2 >= 1 && h2 <= 11) endMins = (h2 + 12) * 60 + m2;
      } else if (isDay && !isMorning && !hasLeadingZero1) {
        if (h1 >= 1 && h1 <= 6) h1 += 12;
        startMins = h1 * 60 + m1;
        if (h2 >= 1 && h2 <= 6) endMins = (h2 + 12) * 60 + m2;
      } else if (
        hasRefClock &&
        targetIsToday &&
        !isMorning &&
        !isNight &&
        !hasLeadingZero1 &&
        h1 >= 1 &&
        h1 <= 11 &&
        (isNow || startMins < nowMins - 60) &&
        (h1 + 12) * 60 + m1 >= nowMins - 90
      ) {
        h1 += 12;
        startMins = h1 * 60 + m1;
        if (h2 === 12 || (h2 === 0 && m2 === 0) || h2 === 24) {
          endMins = 23 * 60 + 59;
        } else if (h2 >= 1 && h2 <= 11 && (h2 + 12) * 60 + m2 > startMins) {
          endMins = (h2 + 12) * 60 + m2;
        } else if (h2 >= 1 && h2 <= 5 && h1 >= 18) {
          endMins = 23 * 60 + 59;
        }
      } else if (h1 >= 18 && h2 === 0 && m2 === 0) {
        endMins = 23 * 60 + 59;
      }

      if (endMins > startMins) {
        startTime = minutesToTime(startMins);
        endTime = minutesToTime(Math.min(23 * 60 + 59, endMins));
      } else {
        needsTimeClarification = true;
      }
    }
  }

  if (!startTime && !rangeMatch) {
    const atMatch = low.match(
      /(?:^|[\s,;(])в\s+(\d{1,2})(?:[:.\s](\d{2}))?(?:\s*ч(?:ас(?:а|ов)?)?)?(?=$|[\s,;.!?)])/i
    );
    if (atMatch) {
      const rawHh = atMatch[1];
      const hasLeadingZero = /^0\d$/.test(rawHh);
      let hh = Number(rawHh);
      const mm = atMatch[2] ? Number(atMatch[2]) : 0;
      if (hh <= 23 && mm <= 59) {
        if (isEvening && !isMorning && !hasLeadingZero && hh >= 1 && hh <= 11) {
          hh += 12;
        } else if (isDay && !isMorning && !hasLeadingZero && hh >= 1 && hh <= 6) {
          hh += 12;
        } else if (
          hasRefClock &&
          targetIsToday &&
          !isMorning &&
          !isNight &&
          !hasLeadingZero &&
          hh >= 1 &&
          hh <= 11 &&
          (isNow || hh * 60 + mm < nowMins - 60) &&
          (hh + 12) * 60 + mm >= nowMins - 90
        ) {
          hh += 12;
        }
        const startMins = hh * 60 + mm;
        const dur = explicitDurMins ?? 60;
        const endMins = Math.min(23 * 60 + 59, startMins + dur);
        // Prevent zero-length or sub-5-minute intervals at the 23:59 day boundary (P2 #8)
        if (endMins - startMins < 5) {
          needsTimeClarification = true;
        } else {
          startTime = minutesToTime(startMins);
          endTime = minutesToTime(endMins);
        }
      }
    }
  }

  // Relative time expressions: "через полчаса", "через 30 минут", "через час", "сейчас ... на 2 часа"
  if (!startTime && !rangeMatch && !needsTimeClarification && hasRefClock && targetIsToday) {
    const relMatch = low.match(
      /(?:^|[\s,;(])через\s+(полтора\s+часа|полчаса|час|(\d+(?:[.,]\d+)?)\s*(ч(?:ас(?:а|ов)?)?|мин(?:ут[уы]?)?))(?=$|[\s,;.!?)])/i
    );
    if (relMatch) {
      let delta = 0;
      const rw = relMatch[1].toLowerCase();
      if (rw.startsWith('полтора')) delta = 90;
      else if (rw.startsWith('полчаса')) delta = 30;
      else if (rw === 'час') delta = 60;
      else if (relMatch[2] && relMatch[3]) {
        const val = Number(relMatch[2].replace(',', '.'));
        if (Number.isFinite(val) && val > 0) {
          delta = Math.round(relMatch[3].startsWith('ч') ? val * 60 : val);
        }
      }
      if (delta > 0 && nowMins + delta <= 23 * 60 + 54) {
        const sM = nowMins + delta;
        const dur = explicitDurMins ?? 60;
        startTime = minutesToTime(sM);
        endTime = minutesToTime(Math.min(23 * 60 + 59, sM + dur));
      }
    } else if (isNow && explicitDurMins !== null && nowMins <= 23 * 60 + 54) {
      startTime = minutesToTime(nowMins);
      endTime = minutesToTime(Math.min(23 * 60 + 59, nowMins + explicitDurMins));
    }
  }

  let cleanTitle = text
    .replace(/(?:^|\s)#(?:учёба|учеба|зал|быт|личное)(?=$|\s)/gi, ' ')
    .replace(
      /(?:^|\s)(?:сегодня|завтра|послезавтра)\s+(?:(?:утром|днём|днем|вечером|ночью)\s+)?(?:с\s+\d{1,2}(?:[:.\s]\d{2})?\s*(?:до|[-–—])\s*\d{1,2}(?:[:.\s]\d{2})?|в\s+\d{1,2}(?:[:.\s]\d{2})?(?:\s*ч(?:ас(?:а|ов)?)?)?)(?=$|[\s,;.!?)])/gi,
      ' '
    )
    .replace(
      /(?:^|\s)(?:с\s+)?\d{1,2}(?:[:.\s]\d{2})?\s*(?:до|[-–—])\s*\d{1,2}(?:[:.\s]\d{2})?(?=$|[\s,;.!?)])/gi,
      (m) => (m.toLowerCase().includes('с ') || m.includes(':') ? ' ' : m)
    )
    .replace(/(?:^|\s)в\s+\d{1,2}(?:[:.\s]\d{2})?(?:\s*ч(?:ас(?:а|ов)?)?)?(?=$|[\s,;.!?)])/gi, ' ')
    .replace(
      /(?:^|\s)через\s+(?:полтора\s+часа|полчаса|час|\d+(?:[.,]\d+)?\s*(?:ч(?:ас(?:а|ов)?)?|мин(?:ут[уы]?)?))(?=$|[\s,;.!?)])/gi,
      ' '
    )
    .replace(
      /(?:^|\s)на\s+(?:полтора\s+часа|полчаса|час|\d+(?:[.,]\d+)?\s*(?:ч(?:ас(?:а|ов)?)?|мин(?:ут[уы]?)?))(?=$|[\s,;.!?)])/gi,
      ' '
    )
    .replace(/(?:^|\s)(?:утром|днём|днем|вечером|ночью)(?=$|[\s,;.!?)])/gi, ' ')
    .replace(/^\s*(?:сейчас\s+я|я\s+сейчас|сейчас)\s+/i, '')
    .replace(/\s+(?:наверное|наверно|примерно|вроде)(?=$|[.!?,;])/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!cleanTitle) cleanTitle = text;
  cleanTitle = cleanTitle.charAt(0).toUpperCase() + cleanTitle.slice(1);

  return {
    title: cleanTitle,
    tag: detectRussianTag(text, fallbackTag),
    date,
    startTime,
    endTime,
    ...(needsTimeClarification ? { needsTimeClarification: true } : {}),
  };
}
