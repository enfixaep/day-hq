import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
}

export const BottomSheet: React.FC<BottomSheetProps> = ({ open, onClose, title, children }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center sm:p-4 justify-center bg-black/40 backdrop-blur-[1.5px] animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-t-[22px] sm:rounded-2xl border-t sm:border border-[var(--border)] bg-[var(--bg-elevated)] shadow-2xl animate-sheet-up safe-sheet-bottom sm:pb-4 max-h-[88dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col items-center pt-2.5 sm:pt-3.5 pb-1 px-5 shrink-0">
          <div className="h-1 w-9 rounded-full bg-[var(--border-strong)] mb-3 sm:hidden" />
          {title && (
            <div className="w-full flex items-center justify-between pb-2.5 border-b border-[var(--border)]">
              <h3 className="text-[16px] font-semibold tracking-tight text-[var(--text)]">
                {title}
              </h3>
              <button
                type="button"
                onClick={onClose}
                aria-label="Закрыть"
                className="h-9 w-9 -mr-1.5 flex items-center justify-center rounded-full text-[var(--text-secondary)] active:bg-[var(--bg-subtle)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        <div className="overflow-y-auto sheet-scroll px-5 pt-3 pb-4">{children}</div>
      </div>
    </div>
  );
};
