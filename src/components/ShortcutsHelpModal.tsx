import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

interface ShortcutsHelpModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS: Array<{ keys: string[]; label: string }> = [
  { keys: ['Ctrl', 'K'], label: 'Поиск и быстрая команда (также /)' },
  { keys: ['N'], label: 'Новая запись (рус. Т)' },
  { keys: ['1'], label: 'Раздел «Сегодня»' },
  { keys: ['2'], label: 'Раздел «Расписание»' },
  { keys: ['3'], label: 'Раздел «Дедлайны»' },
  { keys: ['4'], label: 'Раздел «Входящие»' },
  { keys: ['R'], label: 'Синхронизировать с облаком (рус. К)' },
  { keys: ['Alt', '↑ / ↓'], label: 'Сдвинуть задачу в расписании на ±15 мин' },
  { keys: ['?'], label: 'Показать эту справку' },
  { keys: ['Esc'], label: 'Закрыть окно или панель' },
];

export const ShortcutsHelpModal: React.FC<ShortcutsHelpModalProps> = ({ open, onClose }) => {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    prevFocusRef.current = document.activeElement as HTMLElement | null;
    const raf = window.requestAnimationFrame(() => closeBtnRef.current?.focus());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey, true);
      const prev = prevFocusRef.current;
      prevFocusRef.current = null;
      if (prev && document.contains(prev)) prev.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-[1.5px] animate-fade-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Горячие клавиши"
        className="w-full max-w-md rounded-[18px] bg-[var(--bg-elevated)] border border-[var(--border)] shadow-pop overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)]">
          <h2 className="text-[17px] font-semibold text-[var(--text)]">Горячие клавиши</h2>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Закрыть справку"
            className="h-9 w-9 rounded-[10px] flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
          >
            <X className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>
        <div className="px-5 py-3 divide-y divide-[var(--border)]">
          {SHORTCUTS.map((s) => (
            <div key={s.label} className="py-2.5 flex items-center justify-between gap-4">
              <span className="text-[14px] text-[var(--text)]">{s.label}</span>
              <span className="flex items-center gap-1 shrink-0">
                {s.keys.map((k) => (
                  <kbd
                    key={k}
                    className="px-2 py-0.5 rounded-[6px] bg-[var(--bg-subtle)] border border-[var(--border)] text-[12px] font-medium tabular-nums text-[var(--text-secondary)]"
                  >
                    {k}
                  </kbd>
                ))}
              </span>
            </div>
          ))}
        </div>
        <div className="px-5 py-3 bg-[var(--bg)] border-t border-[var(--border)] text-[12.5px] text-[var(--text-secondary)]">
          Сочетания не перехватывают ввод в текстовых полях и системные Ctrl+Z / Ctrl+C / Ctrl+V.
        </div>
      </div>
    </div>
  );
};
