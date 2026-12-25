import { TaskTag } from '../types';
import { addDaysISO, minutesToTime, todayISO } from './dates';

export function detectRussianTag(text: string, fallback: TaskTag = 'Учёба'): TaskTag {
  const low = text.toLowerCase();
  if (/#зал\b/.test(low) || /трениров|спорт|бег/.test(low)) return 'Зал';
  if (/#личное\b/.test(low) || /стриж|подстрич|врач|стоматолог|встреч|друз|кино/.test(low)) {
    return 'Личное';
  }
  if (/#быт\b/.test(low) || /купить|магазин|уборк|аптек/.test(low)) return 'Быт';
  return fallback;
}

export function parseNaturalRussianTask(
  rawText: string,
  createdAtIso?: string,
  fallbackTag: TaskTag = 'Учёба'
): {
  title: string;
  tag: TaskTag;
  date?: string;
  startTime?: string;
  endTime?: string;
} {
  const text = rawText.trim();
  const low = text.toLowerCase();
  const today = todayISO();

  let refIso = today;
  if (createdAtIso) {
    const cDt = new Date(createdAtIso);
    if (!Number.isNaN(cDt.getTime())) {
      const y = cDt.getFullYear();
      const m = String(cDt.getMonth() + 1).padStart(2, '0');
      const d = String(cDt.getDate()).padStart(2, '0');
      refIso = `${y}-${m}-${d}`;
      if (cDt.getHours() < 5 && /\bзавтра\b/i.test(low)) {
        refIso = addDaysISO(refIso, -1);
      }
    }
  }

  let date: string | undefined;
  if (/\bпослезавтра\b/i.test(low)) date = addDaysISO(refIso, 2);
  else if (/\bзавтра\b/i.test(low)) date = addDaysISO(refIso, 1);
  else if (/\bсегодня\b/i.test(low)) date = refIso;

  let startTime: string | undefined;
  let endTime: string | undefined;

  const rangeMatch = low.match(
    /(?:с\s*)?(\d{1,2})(?:[:.\s](\d{2}))?\s*(?:до|[-–—])\s*(\d{1,2})(?:[:.\s](\d{2}))?\b/
  );
  if (rangeMatch && (low.includes('с ') || low.includes(':'))) {
    const h1 = Number(rangeMatch[1]);
    const m1 = rangeMatch[2] ? Number(rangeMatch[2]) : 0;
    const h2 = Number(rangeMatch[3]);
    const m2 = rangeMatch[4] ? Number(rangeMatch[4]) : 0;
    if (h1 <= 23 && h2 <= 23 && h2 * 60 + m2 > h1 * 60 + m1) {
      startTime = minutesToTime(h1 * 60 + m1);
      endTime = minutesToTime(h2 * 60 + m2);
    }
  }

  if (!startTime) {
    const atMatch = low.match(/\bв\s+(\d{1,2})(?:[:.\s](\d{2}))?(?:\s*ч(?:ас[ао]?в)?)?\b/);
    if (atMatch) {
      const hh = Number(atMatch[1]);
      const mm = atMatch[2] ? Number(atMatch[2]) : 0;
      if (hh <= 23 && mm <= 59) {
        startTime = minutesToTime(hh * 60 + mm);
        endTime = minutesToTime(Math.min(23 * 60 + 59, hh * 60 + mm + 60));
      }
    }
  }

  let cleanTitle = text
    .replace(/#(учёба|учеба|зал|быт|личное)\b/gi, '')
    .replace(/\s+\b(сегодня|завтра|послезавтра)\s+в\s+\d{1,2}(?:[:.\s]\d{2})?\b/gi, '')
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
  };
}
