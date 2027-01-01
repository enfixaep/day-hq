import React, { useRef, useState } from 'react';
import { ArrowRight, Check } from 'lucide-react';

interface SwipeableTaskRowProps {
  done: boolean;
  onComplete: () => void;
  onDeferTomorrow: () => void;
  children: React.ReactNode;
}

const COMMIT_THRESHOLD = 68;
const MAX_OFFSET = 92;
const EDGE_GUARD_PX = 24;

export const SwipeableTaskRow: React.FC<SwipeableTaskRowProps> = ({
  done,
  onComplete,
  onDeferTomorrow,
  children,
}) => {
  const [offsetX, setOffsetX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startRef = useRef<{ x: number; y: number; locked: 'h' | 'v' | null; active: boolean } | null>(null);

  const cancelDrag = () => {
    startRef.current = null;
    setDragging(false);
    setOffsetX(0);
  };

  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    if (!t) return;
    // Do not hijack iOS system edge back-swipe gesture
    if (t.clientX <= EDGE_GUARD_PX) return;
    startRef.current = { x: t.clientX, y: t.clientY, locked: null, active: true };
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const st = startRef.current;
    const t = e.touches[0];
    if (!st || !st.active || !t) return;
    const dx = t.clientX - st.x;
    const dy = t.clientY - st.y;

    if (st.locked === null) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dy) > Math.abs(dx)) {
        st.locked = 'v';
        st.active = false;
        return;
      }
      st.locked = 'h';
      setDragging(true);
    }

    if (st.locked !== 'h') return;
    const minX = done ? 0 : -MAX_OFFSET;
    const clamped = Math.max(minX, Math.min(MAX_OFFSET, dx));
    setOffsetX(clamped);
  };

  const onTouchEnd = () => {
    const st = startRef.current;
    const dx = offsetX;
    if (!st || st.locked !== 'h') {
      cancelDrag();
      return;
    }
    cancelDrag();

    if (dx >= COMMIT_THRESHOLD) {
      try {
        navigator.vibrate?.(10);
      } catch {
        // optional haptics
      }
      onComplete();
    } else if (!done && dx <= -COMMIT_THRESHOLD) {
      try {
        navigator.vibrate?.(10);
      } catch {
        // optional haptics
      }
      onDeferTomorrow();
    }
  };

  const showRight = offsetX > 14;
  const showLeft = offsetX < -14 && !done;

  return (
    <div className="relative overflow-hidden rounded-[12px]">
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 flex items-center justify-between px-4 transition-opacity duration-150 ${
          showRight
            ? 'bg-[var(--ok-soft)] text-[var(--ok)] opacity-100'
            : showLeft
            ? 'bg-[var(--accent-soft)] text-[var(--accent)] opacity-100'
            : 'opacity-0'
        }`}
      >
        <span className="flex items-center gap-1.5 text-[13.5px] font-medium">
          <Check className="w-4 h-4" strokeWidth={2} />
          {done ? 'Вернуть' : 'Готово'}
        </span>
        <span className="flex items-center gap-1.5 text-[13.5px] font-medium">
          На завтра
          <ArrowRight className="w-4 h-4" strokeWidth={2} />
        </span>
      </div>

      <div
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={cancelDrag}
        onPointerCancel={cancelDrag}
        style={{ transform: offsetX ? `translate3d(${offsetX}px, 0, 0)` : undefined }}
        className={dragging ? '' : 'transition-transform duration-200 ease-out'}
      >
        {children}
      </div>
    </div>
  );
};
