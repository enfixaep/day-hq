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
  if (reDayAfter.test(low)) date = addDaysISO(refIso, 2);
  else if (reTomorrow.test(low)) date = addDaysISO(refIso, 1);
  else if (reToday.test(low)) date = refIso;

  let startTime: string | undefined;
  let endTime: string | undefined;
  let needsTimeClarification = false;

  const rangeMatch = low.match(
    /(?:(?:^|\s)с\s+)?(\d{1,2})(?:[:.\s](\d{2}))?\s*(?:до|[-–—])\s*(\d{1,2})(?:[:.\s](\d{2}))?(?=$|[\s,;.!?)])/
  );
  if (rangeMatch && (/(?:^|\s)с\s+\d/.test(low) || low.includes(':'))) {
    const h1 = Number(rangeMatch[1]);
    const m1 = rangeMatch[2] ? Number(rangeMatch[2]) : 0;
    const h2 = Number(rangeMatch[3]);
    const m2 = rangeMatch[4] ? Number(rangeMatch[4]) : 0;
    // Strict validation: hours 0..23, minutes 0..59, positive duration within day
    if (h1 <= 23 && h2 <= 23 && m1 <= 59 && m2 <= 59 && h2 * 60 + m2 > h1 * 60 + m1) {
      startTime = minutesToTime(h1 * 60 + m1);
      endTime = minutesToTime(h2 * 60 + m2);
    } else if (h1 <= 23 && h2 <= 23 && m1 <= 59 && m2 <= 59) {
      needsTimeClarification = true;
    }
  }

  if (!startTime && !rangeMatch) {
    const atMatch = low.match(
      /(?:^|[\s,;(])в\s+(\d{1,2})(?:[:.\s](\d{2}))?(?:\s*ч(?:ас(?:а|ов)?)?)?(?=$|[\s,;.!?)])/i
    );
    if (atMatch) {
      const hh = Number(atMatch[1]);
      const mm = atMatch[2] ? Number(atMatch[2]) : 0;
      if (hh <= 23 && mm <= 59) {
        const startMins = hh * 60 + mm;
        const endMins = Math.min(23 * 60 + 59, startMins + 60);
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

  let cleanTitle = text
    .replace(/(?:^|\s)#(?:учёба|учеба|зал|быт|личное)(?=$|\s)/gi, ' ')
    .replace(
      /(?:^|\s)(?:сегодня|завтра|послезавтра)\s+в\s+\d{1,2}(?:[:.\s]\d{2})?(?=$|[\s,;.!?)])/gi,
      ' '
    )
    .replace(/(?:^|\s)в\s+\d{1,2}(?:[:.\s]\d{2})(?=$|[\s,;.!?)])/gi, ' ')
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
