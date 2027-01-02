import type React from 'react';
import { useCallback, useRef, useState } from 'react';
import {
  applyRubberBand,
  type GestureTimeSource,
  initGestureTimestamp,
  readGestureTimestamp,
  resolveReleaseVelocity,
} from './useSheetDrag';

export interface UseHorizontalSwipeOptions {
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  enabled?: boolean;
}

export interface UseHorizontalSwipeResult {
  offsetX: number;
  isDragging: boolean;
  handlers: {
    onTouchStart: (e: React.TouchEvent) => void;
    onTouchMove: (e: React.TouchEvent) => void;
    onTouchEnd: (e: React.TouchEvent) => void;
    onTouchCancel: () => void;
  };
}

const EDGE_GUARD_PX = 24;
const SKIP_SELECTOR = '[data-swipe-row], input, textarea, select, [data-no-day-swipe]';

/**
 * Decides whether a horizontal swipe commits left or right based on
 * displacement (px) and release velocity (px/ms).
 */
export function shouldCommitHorizontalSwipe(
  dx: number,
  velocityX: number
): 'left' | 'right' | null {
  if (dx >= 64 || (dx >= 28 && velocityX >= 0.45)) return 'right';
  if (dx <= -64 || (dx <= -28 && velocityX <= -0.45)) return 'left';
  return null;
}

interface SwipeState {
  startX: number;
  startY: number;
  lastX: number;
  timeSource: GestureTimeSource;
  lastTime: number | null;
  lastMoveTime: number | null;
  rawDx: number;
  velocityX: number;
  locked: 'h' | 'v' | null;
}

export function useHorizontalSwipe({
  onSwipeLeft,
  onSwipeRight,
  enabled = true,
}: UseHorizontalSwipeOptions): UseHorizontalSwipeResult {
  const [offsetX, setOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const stateRef = useRef<SwipeState | null>(null);
  const onLeftRef = useRef(onSwipeLeft);
  const onRightRef = useRef(onSwipeRight);
  onLeftRef.current = onSwipeLeft;
  onRightRef.current = onSwipeRight;

  const reset = useCallback(() => {
    stateRef.current = null;
    setOffsetX(0);
    setIsDragging(false);
  }, []);

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (!enabled) return;
      const t = e.touches[0];
      if (!t) return;
      // Preserve iOS system left-edge back-swipe gesture
      if (t.clientX <= EDGE_GUARD_PX) return;

      const target = e.target as Element | null;
      if (target && typeof target.closest === 'function' && target.closest(SKIP_SELECTOR)) {
        return;
      }

      const { time, source } = initGestureTimestamp(e);
      stateRef.current = {
        startX: t.clientX,
        startY: t.clientY,
        lastX: t.clientX,
        timeSource: source,
        lastTime: time,
        lastMoveTime: null,
        rawDx: 0,
        velocityX: 0,
        locked: null,
      };
    },
    [enabled]
  );

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (!enabled) return;
      const st = stateRef.current;
      const t = e.touches[0];
      if (!st || !t) return;

      const dx = t.clientX - st.startX;
      const dy = t.clientY - st.startY;

      if (st.locked === null) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        // Strict angle lock: horizontal must clearly dominate vertical scroll
        if (Math.abs(dx) > Math.abs(dy) * 1.25) {
          st.locked = 'h';
          setIsDragging(true);
        } else {
          st.locked = 'v';
          return;
        }
      }

      if (st.locked !== 'h') return;

      const now = readGestureTimestamp(e, st.timeSource);
      if (now !== null && st.lastTime !== null && now > st.lastTime) {
        st.velocityX = (t.clientX - st.lastX) / (now - st.lastTime);
        st.lastTime = now;
        st.lastMoveTime = now;
      } else if (now !== null && st.lastTime !== null && now === st.lastTime) {
        st.velocityX = 0;
        st.lastMoveTime = null;
      } else {
        st.velocityX = 0;
        st.lastMoveTime = null;
        st.lastTime = null;
      }
      st.lastX = t.clientX;
      st.rawDx = dx;

      setOffsetX(applyRubberBand(dx, 72, 0.5));
    },
    [enabled]
  );

  const onTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      const st = stateRef.current;
      if (!enabled || !st || st.locked !== 'h') {
        reset();
        return;
      }

      const endTime = readGestureTimestamp(e, st.timeSource);
      const velocityX = resolveReleaseVelocity(st.velocityX, st.lastMoveTime, endTime);
      const decision = shouldCommitHorizontalSwipe(st.rawDx, velocityX);
      reset();

      if (decision === 'left') {
        onLeftRef.current?.();
      } else if (decision === 'right') {
        onRightRef.current?.();
      }
    },
    [enabled, reset]
  );

  return {
    offsetX,
    isDragging,
    handlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel: reset,
    },
  };
}
