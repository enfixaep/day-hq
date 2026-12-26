import React, { useEffect, useState } from 'react';
import { Calendar, Trash2 } from 'lucide-react';
import { LessonBlock } from '../types';
import { timeToMinutes } from '../lib/dates';
import { BottomSheet } from './BottomSheet';

interface EventSheetProps {
  event: LessonBlock | null;
  onClose: () => void;
  onUpdate: (
    eventId: string,
    patch: Partial<Pick<LessonBlock, 'title' | 'date' | 'startTime' | 'endTime' | 'location'>>
  ) => void;
  onDelete: (eventId: string) => void;
}

export const EventSheet: React.FC<EventSheetProps> = ({
  event,
  onClose,
  onUpdate,
  onDelete,
}) => {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [startTime, setStartTime] = useState('16:00');
  const [endTime, setEndTime] = useState('17:00');
  const [location, setLocation] = useState('');
  const [timeError, setTimeError] = useState<string | null>(null);

  useEffect(() => {
    if (!event) return;
    setTitle(event.title);
    setDate(event.date);
    setStartTime(event.startTime);
    setEndTime(event.endTime);
    setLocation(event.location || '');
    setTimeError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event?.id]);

  if (!event) return null;

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const s = timeToMinutes(startTime);
    const en = timeToMinutes(endTime);
    if (s === null || en === null || en <= s) {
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
    <BottomSheet open={Boolean(event)} onClose={onClose} title="Событие календаря (iCloud)">
      <form onSubmit={handleSave} className="space-y-3.5">
        <div>
          <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
            Название события
          </label>
          <input
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
          />
        </div>

        <div>
          <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
            Дата
          </label>
          <input
            type="date"
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 tabular-nums text-[var(--text)]"
          />
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
              Начало
            </label>
            <input
              type="time"
              required
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 tabular-nums text-[var(--text)]"
            />
          </div>
          <div>
            <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
              Конец
            </label>
            <input
              type="time"
              required
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 tabular-nums text-[var(--text)]"
            />
          </div>
        </div>

        <div>
          <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1">
            Место (опционально)
          </label>
          <input
            type="text"
            placeholder="Адрес или локация"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
          />
        </div>

        {timeError && (
          <p className="text-[12px] text-[var(--terra)] font-medium">{timeError}</p>
        )}

        <p className="text-[11.5px] text-[var(--text-tertiary)]">
          Правки и удаление автоматически синхронизируются с твоим iCloud Календарём на iPhone.
        </p>

        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              onDelete(event.id);
              onClose();
            }}
            className="h-11 px-3.5 rounded-xl border border-[var(--terra)]/30 bg-[var(--terra-soft)] text-[var(--terra)] font-medium text-[13.5px] flex items-center gap-1.5 active:scale-97"
          >
            <Trash2 className="w-4 h-4" />
            Удалить
          </button>
          <button
            type="submit"
            className="flex-1 h-11 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] font-medium text-[14px] flex items-center justify-center gap-1.5 active:scale-97"
          >
            <Calendar className="w-4 h-4" />
            Сохранить в iCloud
          </button>
        </div>
      </form>
    </BottomSheet>
  );
};
