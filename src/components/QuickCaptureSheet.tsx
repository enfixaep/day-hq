import React, { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { TaskTag } from '../types';
import { BottomSheet } from './BottomSheet';

const TAGS: TaskTag[] = ['Учёба', 'Быт', 'Зал', 'Личное'];

const TAG_STYLE: Record<TaskTag, string> = {
  Учёба: 'bg-[var(--accent-soft)] text-[var(--accent)]',
  Быт: 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]',
  Зал: 'bg-[var(--ok-soft)] text-[var(--ok)]',
  Личное: 'bg-[var(--terra-soft)] text-[var(--terra)]',
};

interface QuickCaptureSheetProps {
  open: boolean;
  onClose: () => void;
  onQuickAdd: (text: string, autoPlace: boolean, tag: TaskTag) => void;
}

export const QuickCaptureSheet: React.FC<QuickCaptureSheetProps> = ({
  open,
  onClose,
  onQuickAdd,
}) => {
  const [text, setText] = useState('');
  const [autoPlace, setAutoPlace] = useState(true);
  const [tag, setTag] = useState<TaskTag>('Учёба');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 60);
    return () => window.clearTimeout(t);
  }, [open]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    onQuickAdd(text.trim(), autoPlace, tag);
    setText('');
    onClose();
  };

  return (
    <BottomSheet open={open} onClose={onClose} title="Новая запись">
      <form onSubmit={handleSubmit} className="space-y-4">
        <input
          ref={inputRef}
          type="text"
          placeholder={
            autoPlace
              ? 'Завтра в 16:00 стрижка или купить ватман'
              : 'Идея во входящие без времени'
          }
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 text-[var(--text)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)]"
        />

        <div className="grid grid-cols-2 gap-2 rounded-xl bg-[var(--bg)] p-1 border border-[var(--border)]">
          <button
            type="button"
            onClick={() => setAutoPlace(true)}
            className={`min-h-[40px] rounded-lg text-[13px] font-medium transition-colors ${
              autoPlace
                ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                : 'text-[var(--text-secondary)]'
            }`}
          >
            Авторазбор + iCloud
          </button>
          <button
            type="button"
            onClick={() => setAutoPlace(false)}
            className={`min-h-[40px] rounded-lg text-[13px] font-medium transition-colors ${
              !autoPlace
                ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                : 'text-[var(--text-secondary)]'
            }`}
          >
            Во входящие
          </button>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {TAGS.map((tg) => (
            <button
              key={tg}
              type="button"
              onClick={() => setTag(tg)}
              className={`min-h-[40px] px-3 rounded-xl text-[13px] font-medium transition-colors ${
                tag === tg
                  ? TAG_STYLE[tg]
                  : 'bg-[var(--bg)] border border-[var(--border)] text-[var(--text-secondary)]'
              }`}
            >
              {tg}
            </button>
          ))}
        </div>

        <button
          type="submit"
          disabled={!text.trim()}
          className="w-full h-11 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] font-medium text-[14px] flex items-center justify-center gap-2 disabled:opacity-35 active:scale-98 transition-transform"
        >
          <Plus className="w-4 h-4" strokeWidth={2} />
          {autoPlace ? 'Разобрать и поставить' : 'Сохранить во входящие'}
        </button>
      </form>
    </BottomSheet>
  );
};
