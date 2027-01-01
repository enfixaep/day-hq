import React, { useEffect, useId, useRef, useState } from 'react';
import { Maximize2, Minimize2, X } from 'lucide-react';
import { useSheetDrag } from '../hooks/useSheetDrag';

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  ariaLabel?: string;
  allowExpand?: boolean;
  children: React.ReactNode;
}

const openSheetStack: string[] = [];
const EXIT_DURATION_MS = 200;

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const BottomSheet: React.FC<BottomSheetProps> = ({
  open,
  onClose,
  title,
  ariaLabel,
  allowExpand = false,
  children,
}) => {
  const sheetId = useId();
  const titleId = `${sheetId}-title`;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [expanded, setExpanded] = useState(false);
  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);

  const { dragY, isDragging, backdropOpacity, handlers } = useSheetDrag({
    open,
    allowExpand,
    expanded,
    onExpandChange: setExpanded,
    onClose,
    scrollRef,
  });

  useEffect(() => {
    if (open) {
      setRendered(true);
      setClosing(false);
      return;
    }

    if (!rendered) return;
    setClosing(true);
    const timer = window.setTimeout(() => {
      setRendered(false);
      setClosing(false);
      setExpanded(false);
    }, EXIT_DURATION_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [open, rendered]);

  useEffect(() => {
    if (!open) {
      return;
    }

    previousFocusRef.current = document.activeElement as HTMLElement | null;
    openSheetStack.push(sheetId);

    // Lock background body scroll while topmost modal is open
    const prevOverflow = document.body.style.overflow;
    if (openSheetStack.length === 1) {
      document.body.style.overflow = 'hidden';
    }

    const rafId = window.requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (!panel) return;
      if (panel.contains(document.activeElement)) return;
      const focusables = panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        panel.focus();
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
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
      if (openSheetStack.length === 0) {
        document.body.style.overflow = prevOverflow;
      }
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) {
        prev.focus();
      }
    };
  }, [open, sheetId]);

  if (!rendered) return null;

  const panelTransformStyle: React.CSSProperties | undefined =
    dragY !== 0 && !closing ? { transform: `translate3d(0, ${dragY}px, 0)` } : undefined;

  const backdropStyle: React.CSSProperties | undefined =
    isDragging && !closing ? { opacity: backdropOpacity } : undefined;

  return (
    <div
      style={backdropStyle}
      className={`fixed inset-0 z-50 flex items-end sm:items-center sm:p-4 justify-center bg-[var(--backdrop)] backdrop-blur-[2px] ${
        closing ? 'animate-fade-out pointer-events-none' : 'animate-fade-in'
      }`}
      onClick={closing ? undefined : onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={!title ? ariaLabel || 'Диалоговое окно' : undefined}
        tabIndex={-1}
        style={panelTransformStyle}
        onTouchStart={handlers.onTouchStart}
        onTouchMove={handlers.onTouchMove}
        onTouchEnd={handlers.onTouchEnd}
        onTouchCancel={handlers.onTouchCancel}
        className={`w-full max-w-lg rounded-t-[20px] sm:rounded-[20px] border-t sm:border border-[var(--border)] bg-[var(--bg-elevated)] shadow-pop safe-sheet-bottom sm:pb-4 flex flex-col focus:outline-none ${
          closing
            ? 'animate-sheet-down'
            : isDragging
            ? ''
            : 'animate-sheet-up transition-[transform,max-height] duration-[260ms] ease-[var(--ease-ios)]'
        } ${expanded ? 'max-h-[96dvh] h-[94dvh] sm:h-auto' : 'max-h-[88dvh]'}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col items-center pt-2 sm:pt-3 pb-1 px-5 shrink-0">
          <div className="h-1 w-9 rounded-full bg-[var(--bg-muted)] mb-2 sm:hidden" />
          {title && (
            <div className="w-full flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border)]">
              <h3
                id={titleId}
                className="text-[17px] font-semibold tracking-tight text-[var(--text)] truncate"
              >
                {title}
              </h3>
              <div className="flex items-center gap-1 shrink-0 -mr-2">
                {allowExpand && (
                  <button
                    type="button"
                    onClick={() => setExpanded((v) => !v)}
                    aria-label={expanded ? 'Свернуть окно' : 'Развернуть на весь экран'}
                    className="sm:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-[var(--text-secondary)] active:bg-[var(--bg-subtle)] transition-colors"
                  >
                    {expanded ? (
                      <Minimize2 className="w-4 h-4" strokeWidth={1.75} />
                    ) : (
                      <Maximize2 className="w-4 h-4" strokeWidth={1.75} />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Закрыть"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-[var(--text-secondary)] active:bg-[var(--bg-subtle)] transition-colors"
                >
                  <X className="w-4 h-4" strokeWidth={1.75} />
                </button>
              </div>
            </div>
          )}
        </div>

        <div ref={scrollRef} className="overflow-y-auto sheet-scroll px-5 pt-3 pb-3 flex-1 min-h-0">
          {children}
        </div>
      </div>
    </div>
  );
};
