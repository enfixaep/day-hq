import React, { useEffect, useMemo, useState } from 'react';
import { Clock } from 'lucide-react';
import { LessonBlock, ScheduledTask } from '../types';
import { timeToMinutes, todayISO } from '../lib/dates';

interface NowBannerProps {
  calendarEvents: LessonBlock[];
  tasks: ScheduledTask[];
}

interface TimelineEntry {
  id: string;
  title: string;
  startMins: number;
  endMins: number;
  startTime: string;
  endTime: string;
  kind: 'event' | 'task';
}

function formatRemainingRu(mins: number): string {
  const m = Math.max(1, Math.round(mins));
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `${h} ч` : `${h} ч ${rem} мин`;
}

export const NowBanner: React.FC<NowBannerProps> = ({ calendarEvents, tasks }) => {
  const [nowMins, setNowMins] = useState(() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  });

  useEffect(() => {
    const tick = () => {
      const d = new Date();
      setNowMins(d.getHours() * 60 + d.getMinutes());
    };
    const id = window.setInterval(tick, 30000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  const today = todayISO();

  const status = useMemo(() => {
    const entries: TimelineEntry[] = [];
    for (const ev of calendarEvents) {
      if (ev.date !== today) continue;
      const s = timeToMinutes(ev.startTime);
      const e = timeToMinutes(ev.endTime);
      if (s !== null && e !== null && e > s) {
        entries.push({
          id: ev.id,
          title: ev.title,
          startMins: s,
          endMins: e,
          startTime: ev.startTime,
          endTime: ev.endTime,
          kind: 'event',
        });
      }
    }
    for (const t of tasks) {
      if (t.date !== today || t.done || !t.startTime) continue;
      const s = timeToMinutes(t.startTime);
      const e = timeToMinutes(t.endTime) ?? (s !== null ? s + 60 : null);
      if (s !== null && e !== null && e > s) {
        entries.push({
          id: t.id,
          title: t.title,
          startMins: s,
          endMins: e,
          startTime: t.startTime,
          endTime: t.endTime || '',
          kind: 'task',
        });
      }
    }
    entries.sort((a, b) => a.startMins - b.startMins);

    const active = entries.find((e) => nowMins >= e.startMins && nowMins < e.endMins);
    if (active) {
      const total = Math.max(1, active.endMins - active.startMins);
      const elapsed = Math.max(0, nowMins - active.startMins);
      const pct = Math.min(100, Math.round((elapsed / total) * 100));
      return {
        mode: 'active' as const,
        item: active,
        remainingMins: active.endMins - nowMins,
        pct,
      };
    }

    const next = entries.find((e) => e.startMins > nowMins);
    if (next) {
      return {
        mode: 'upcoming' as const,
        item: next,
        untilMins: next.startMins - nowMins,
      };
    }

    return null;
  }, [calendarEvents, tasks, today, nowMins]);

  if (!status) return null;

  if (status.mode === 'active') {
    return (
      <section className="rounded-2xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/55 px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="h-2 w-2 rounded-full bg-[var(--accent)] animate-pulse shrink-0" />
            <span className="text-[12.5px] font-semibold text-[var(--accent)] shrink-0">
              Сейчас
            </span>
            <span className="text-[13.5px] font-medium text-[var(--text)] truncate">
              {status.item.title}
            </span>
          </div>
          <span className="text-[12px] font-medium tabular-nums text-[var(--text-secondary)] shrink-0">
            осталось {formatRemainingRu(status.remainingMins)}
          </span>
        </div>
        <div className="mt-2 h-1.5 w-full rounded-full bg-[var(--bg-elevated)]/80 overflow-hidden">
          <div
            style={{ width: `${status.pct}%` }}
            className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
          />
        </div>
      </section>
    );
  }

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3.5 py-2.5 flex items-center justify-between gap-2">
      <div className="flex items-center gap-2 min-w-0">
        <Clock className="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0" />
        <span className="text-[12.5px] text-[var(--text-secondary)] shrink-0">
          Через {formatRemainingRu(status.untilMins)}
        </span>
        <span className="text-[13.5px] font-medium text-[var(--text)] truncate">
          → {status.item.title}
        </span>
      </div>
      <span className="text-[12px] font-semibold tabular-nums text-[var(--accent)] shrink-0">
        {status.item.startTime}
      </span>
    </section>
  );
};
