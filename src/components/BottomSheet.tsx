import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  ariaLabel?: string;
  children: React.ReactNode;
}

const openSheetStack: string[] = [];

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const BottomSheet: React.FC<BottomSheetProps> = ({
  open,
  onClose,
  title,
  ariaLabel,
  children,
}) => {
  const sheetId = useId();
  const titleId = `${sheetId}-title`;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;

    previousFocusRef.current = document.activeElement as HTMLElement | null;
    openSheetStack.push(sheetId);

    // Move focus into the dialog after mount
    const rafId = window.requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (!panel) return;
      const focusables = panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        panel.focus();
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      // Only the topmost open sheet handles Escape and Tab focus trap
      if (openSheetStack[openSheetStack.length - 1] !== sheetId) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (e.key === 'Tab') {
        const panel = panelRef.current;
        if (!panel) return;
        const focusables = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (el) => el.offsetParent !== null || el === document.activeElement
        );
        if (focusables.length === 0) {
          e.preventDefault();
          panel.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || active === first || !panel.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (!active || active === last || !panel.contains(active)) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', onKeyDown, true);
      const idx = openSheetStack.lastIndexOf(sheetId);
      if (idx !== -1) openSheetStack.splice(idx, 1);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) {
        prev.focus();
      }
    };
  }, [open, sheetId]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center sm:p-4 justify-center bg-black/40 backdrop-blur-[1.5px] animate-fade-in"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={!title ? ariaLabel || 'Диалоговое окно' : undefined}
        tabIndex={-1}
        className="w-full max-w-lg rounded-t-[22px] sm:rounded-2xl border-t sm:border border-[var(--border)] bg-[var(--bg-elevated)] shadow-2xl animate-sheet-up safe-sheet-bottom sm:pb-4 max-h-[88dvh] flex flex-col focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col items-center pt-2.5 sm:pt-3.5 pb-1 px-5 shrink-0">
          <div className="h-1 w-9 rounded-full bg-[var(--border-strong)] mb-3 sm:hidden" />
          {title && (
            <div className="w-full flex items-center justify-between pb-2.5 border-b border-[var(--border)]">
              <h3
                id={titleId}
                className="text-[16px] font-semibold tracking-tight text-[var(--text)]"
              >
                {title}
              </h3>
              <button
                type="button"
                onClick={onClose}
                aria-label="Закрыть"
                className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-full text-[var(--text-secondary)] active:bg-[var(--bg-subtle)] transition-colors"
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
