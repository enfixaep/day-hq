import React, { useEffect, useState } from 'react';
import { Calendar, Lock, MapPin, MoreHorizontal, Trash2, X } from 'lucide-react';
import { LessonBlock } from '../types';
import { computeDurationMinutes } from '../lib/viewHelpers';
import { formatDurationRu } from '../lib/dates';

interface EventInspectorProps {
  event: LessonBlock;
  hasCloudConfig?: boolean;
  showInlineClose?: boolean;
  onClose: () => void;
  onUpdate: (
    eventId: string,
    patch: Partial<Pick<LessonBlock, 'title' | 'date' | 'startTime' | 'endTime' | 'location'>>
  ) => void;
  onDelete: (eventId: string) => void;
}

export const EventInspector: React.FC<EventInspectorProps> = ({
  event,
  hasCloudConfig = false,
  showInlineClose = true,
  onClose,
  onUpdate,
  onDelete,
}) => {
  const isReadOnly = event.source !== 'manual';
  const [title, setTitle] = useState(event.title);
  const [date, setDate] = useState(event.date);
  const [startTime, setStartTime] = useState(event.startTime);
  const [endTime, setEndTime] = useState(event.endTime);
  const [location, setLocation] = useState(event.location || '');
  const [timeError, setTimeError] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    setTitle(event.title);
    setDate(event.date);
    setStartTime(event.startTime);
    setEndTime(event.endTime);
    setLocation(event.location || '');
    setTimeError(null);
    setMoreOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event.id]);

  const dur = computeDurationMinutes(startTime, endTime);
  const sourceLabel =
    event.source === 'gcal' ? 'Google Календарь' : event.source === 'icloud' ? 'iCloud' : 'План';

  if (isReadOnly) {
    return (
      <div className="flex flex-col gap-5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-secondary)] mb-1">
              <Lock className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>{sourceLabel} · только чтение</span>
            </div>
            <h2 className="text-[20px] font-semibold tracking-tight text-[var(--text)] leading-snug">
              {event.title}
            </h2>
          </div>
          {showInlineClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть просмотр"
              className="-mr-2 -mt-1 min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            >
              <X className="w-4 h-4" strokeWidth={1.75} />
            </button>
          )}
        </div>

        <div className="border-y border-[var(--border)] divide-y divide-[var(--border)] text-[14.5px]">
          <div className="flex items-center justify-between py-2.5">
            <span className="text-[var(--text-secondary)]">Дата</span>
            <span className="tabular-nums font-medium text-[var(--text)]">{event.date}</span>
          </div>
          <div className="flex items-center justify-between py-2.5">
            <span className="text-[var(--text-secondary)]">Время</span>
            <span className="tabular-nums font-medium text-[var(--text)]">
              {event.startTime} — {event.endTime}
            </span>
          </div>
          {dur && (
            <div className="flex items-center justify-between py-2.5">
              <span className="text-[var(--text-secondary)]">Длительность</span>
              <span className="tabular-nums font-medium text-[var(--text)]">{formatDurationRu(dur)}</span>
            </div>
          )}
          {event.location && (
            <div className="flex items-center justify-between gap-3 py-2.5">
              <span className="text-[var(--text-secondary)] shrink-0">Место</span>
              <span className="text-[var(--text)] inline-flex items-center gap-1 min-w-0">
                <MapPin className="w-3.5 h-3.5 shrink-0 text-[var(--text-tertiary)]" strokeWidth={1.75} />
                <span className="truncate">{event.location}</span>
              </span>
            </div>
          )}
        </div>

        <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">
          Внешнее событие изменяется в исходном календаре ({sourceLabel}).
        </p>
      </div>
    );
  }

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    if (dur === null || dur < 5) {
      setTimeError('Время окончания должно быть позже начала');
      return;
    }
    setTimeError(null);
    onUpdate(event.id, {
      title: title.trim(),
      date,
      startTime,
      endTime,
      location: location.trim(),
    });
    onClose();
  };

  return (
    <form onSubmit={handleSave} className="flex flex-col gap-4 h-full">
      <div className="flex items-start justify-between gap-2">
        <input
          type="text"
          required
          aria-label="Название события"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="flex-1 min-w-0 bg-transparent text-[20px] font-semibold tracking-tight text-[var(--text)] focus:outline-none border-b border-transparent focus:border-[var(--accent)] pb-0.5"
        />
        {showInlineClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть редактор"
            className="-mr-2 -mt-1 min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
          >
            <X className="w-4 h-4" strokeWidth={1.75} />
          </button>
        )}
      </div>

      <div className="border-y border-[var(--border)] divide-y divide-[var(--border)] text-[14.5px]">
        <div className="flex items-center justify-between py-2.5">
          <span className="text-[var(--text-secondary)]">Дата</span>
          <input
            type="date"
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="rounded-lg bg-[var(--bg)] border border-[var(--border-strong)] px-2 py-1 text-[14px] tabular-nums text-[var(--text)]"
          />
        </div>
        <div className="flex items-center justify-between gap-2 py-2.5">
          <span className="text-[var(--text-secondary)]">Время</span>
          <div className="flex items-center gap-1.5 tabular-nums">
            <input
              type="time"
              required
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="rounded-lg bg-[var(--bg)] border border-[var(--border-strong)] px-2 py-1 text-[14px] text-[var(--text)]"
            />
            <span className="text-[var(--text-tertiary)]">—</span>
            <input
              type="time"
              required
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className="rounded-lg bg-[var(--bg)] border border-[var(--border-strong)] px-2 py-1 text-[14px] text-[var(--text)]"
            />
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 py-2.5">
          <span className="text-[var(--text-secondary)]">Место</span>
          <input
            type="text"
            placeholder="Аудитория или адрес"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            className="min-w-0 flex-1 max-w-[200px] text-right bg-transparent text-[14.5px] text-[var(--text)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
          />
        </div>
      </div>

      {timeError && (
        <p role="alert" className="text-[13px] font-medium text-[var(--terra)]">
          {timeError}
        </p>
      )}

      <div className="mt-auto pt-3 border-t border-[var(--border)] flex items-center justify-between gap-2">
        <button
          type="submit"
          className="flex-1 min-h-[44px] px-4 rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] text-[14.5px] font-medium inline-flex items-center justify-center gap-2"
        >
          <Calendar className="w-4 h-4" strokeWidth={1.75} />
          <span>{hasCloudConfig ? 'Сохранить в iCloud' : 'Сохранить'}</span>
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            aria-label="Дополнительные действия"
            className="min-h-[44px] min-w-[44px] rounded-[10px] flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
          >
            <MoreHorizontal className="w-4 h-4" strokeWidth={1.75} />
          </button>
          {moreOpen && (
            <div className="absolute right-0 bottom-12 z-20 min-w-[176px] rounded-[12px] bg-[var(--bg-elevated)] shadow-pop p-1.5">
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onDelete(event.id);
                  onClose();
                }}
                className="w-full min-h-[40px] px-3 rounded-[8px] text-[13.5px] font-medium text-[var(--terra)] hover:bg-[var(--terra-soft)] flex items-center gap-2"
              >
                <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                <span>Удалить событие</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </form>
  );
};
