import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface UseSheetDragOptions {
  open: boolean;
  allowExpand?: boolean;
  expanded?: boolean;
  onExpandChange?: (expanded: boolean) => void;
  onClose: () => void;
  scrollRef?: React.RefObject<HTMLElement | null>;
}

export interface UseSheetDragResult {
  dragY: number;
  isDragging: boolean;
  backdropOpacity: number;
  handlers: {
    onTouchStart: (e: React.TouchEvent) => void;
    onTouchMove: (e: React.TouchEvent) => void;
    onTouchEnd: (e: React.TouchEvent) => void;
    onTouchCancel: () => void;
  };
}

/**
 * Pure iOS-style hyperbolic rubber-band damping.
 * Monotonically approaches `max` while preserving sign.
 */
export function applyRubberBand(delta: number, max: number, factor = 0.55): number {
  if (delta === 0 || max <= 0 || factor <= 0) return 0;
  const abs = Math.abs(delta);
  const damped = (abs * max * factor) / (max + abs * factor);
  return delta < 0 ? -damped : damped;
}

/**
 * Decides whether a downward sheet drag should dismiss the sheet based on
 * displacement and release velocity (px/ms).
 */
export function shouldDismissSheet(offsetY: number, velocityY: number, height: number): boolean {
  if (offsetY <= 0) return false;
  const safeHeight = height > 0 ? height : 400;
  if (velocityY >= 0.55 && offsetY >= 24) return true;
  const threshold = Math.max(96, safeHeight * 0.28);
  return offsetY >= threshold;
}

export const VELOCITY_FRESHNESS_MS = 100;

export type GestureTimeSource = 'event' | 'clock';

/**
 * Extracts a valid non-negative finite event timestamp (0 is valid).
 */
export function readEventTimestamp(e?: { timeStamp?: unknown } | null): number | null {
  const ts = e?.timeStamp;
  return typeof ts === 'number' && Number.isFinite(ts) && ts >= 0 ? ts : null;
}

export function getFallbackClockNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * Locks a gesture's timestamp scale at touchstart so event timestamps are never mixed with fallback clock values.
 */
export function initGestureTimestamp(
  e?: { timeStamp?: unknown } | null
): { time: number; source: GestureTimeSource } {
  const eventTs = readEventTimestamp(e);
  if (eventTs !== null) {
    return { time: eventTs, source: 'event' };
  }
  return { time: getFallbackClockNow(), source: 'clock' };
}

export function readGestureTimestamp(
  e: { timeStamp?: unknown } | null | undefined,
  source: GestureTimeSource
): number | null {
  if (source === 'event') {
    return readEventTimestamp(e);
  }
  return getFallbackClockNow();
}

/**
 * Returns release velocity only if the last movement is fresher than `maxAgeMs`
 * on a consistent, non-decreasing timestamp scale; otherwise zeroes velocity.
 */
export function resolveReleaseVelocity(
  velocity: number,
  lastMoveTime: number | null,
  endTime: number | null,
  maxAgeMs = VELOCITY_FRESHNESS_MS
): number {
  if (!Number.isFinite(velocity) || velocity === 0) return 0;
  if (
    lastMoveTime === null ||
    endTime === null ||
    !Number.isFinite(lastMoveTime) ||
    !Number.isFinite(endTime)
  ) {
    return 0;
  }
  const ageMs = endTime - lastMoveTime;
  if (ageMs < 0 || ageMs >= maxAgeMs) return 0;
  return velocity;
}

interface DragState {
  startX: number;
  startY: number;
  lastY: number;
  timeSource: GestureTimeSource;
  lastTime: number | null;
  lastMoveTime: number | null;
  velocityY: number;
  startedInScroll: boolean;
  locked: 'v' | 'h' | null;
}

export function useSheetDrag({
  open,
  allowExpand = false,
  expanded = false,
  onExpandChange,
  onClose,
  scrollRef,
}: UseSheetDragOptions): UseSheetDragResult {
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const stateRef = useRef<DragState | null>(null);
  const dragYRef = useRef(0);
  const onCloseRef = useRef(onClose);
  const onExpandChangeRef = useRef(onExpandChange);
  onCloseRef.current = onClose;
  onExpandChangeRef.current = onExpandChange;

  useEffect(() => {
    stateRef.current = null;
    dragYRef.current = 0;
    setDragY(0);
    setIsDragging(false);
  }, [open]);

  const reset = useCallback(() => {
    stateRef.current = null;
    dragYRef.current = 0;
    setDragY(0);
    setIsDragging(false);
  }, []);

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      const scrollEl = scrollRef?.current;
      const target = e.target as Node | null;
      const startedInScroll = Boolean(scrollEl && target && scrollEl.contains(target));
      const { time, source } = initGestureTimestamp(e);
      stateRef.current = {
        startX: t.clientX,
        startY: t.clientY,
        lastY: t.clientY,
        timeSource: source,
        lastTime: time,
        lastMoveTime: null,
        velocityY: 0,
        startedInScroll,
        locked: null,
      };
    },
    [scrollRef]
  );

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      const st = stateRef.current;
      const t = e.touches[0];
      if (!st || !t) return;

      const dx = t.clientX - st.startX;
      const dy = t.clientY - st.startY;

      if (st.locked === null) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        if (Math.abs(dx) > Math.abs(dy)) {
          st.locked = 'h';
          return;
        }
        st.locked = 'v';
      }

      if (st.locked !== 'v') return;

      const scrollEl = scrollRef?.current;
      if (st.startedInScroll && scrollEl && scrollEl.scrollTop > 0) {
        return;
      }

      // If dragging upward inside a scrollable container when already expanded or not expandable,
      // let native scroll take over.
      if (dy < 0 && st.startedInScroll && (!allowExpand || expanded)) {
        return;
      }

      const now = readGestureTimestamp(e, st.timeSource);
      if (now !== null && st.lastTime !== null && now > st.lastTime) {
        st.velocityY = (t.clientY - st.lastY) / (now - st.lastTime);
        st.lastTime = now;
        st.lastMoveTime = now;
      } else if (now !== null && st.lastTime !== null && now === st.lastTime) {
        st.velocityY = 0;
        st.lastMoveTime = null;
      } else {
        st.velocityY = 0;
        st.lastMoveTime = null;
        st.lastTime = null;
      }
      st.lastY = t.clientY;

      let nextY = 0;
      if (dy > 0) {
        nextY = dy;
      } else if (dy < 0) {
        nextY = allowExpand && !expanded ? applyRubberBand(dy, 84, 0.55) : applyRubberBand(dy, 28, 0.35);
      }

      dragYRef.current = nextY;
      setDragY(nextY);
      setIsDragging(true);
    },
    [allowExpand, expanded, scrollRef]
  );

  const onTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      const st = stateRef.current;
      const currentY = dragYRef.current;
      if (!st || st.locked !== 'v') {
        reset();
        return;
      }

      const rect = e.currentTarget?.getBoundingClientRect?.();
      const height = rect && rect.height > 0 ? rect.height : 400;
      const endTime = readGestureTimestamp(e, st.timeSource);
      const velocityY = resolveReleaseVelocity(st.velocityY, st.lastMoveTime, endTime);

      reset();

      if (currentY > 0 && shouldDismissSheet(currentY, velocityY, height)) {
        onCloseRef.current();
      } else if (allowExpand && !expanded && currentY < 0 && (currentY <= -48 || velocityY <= -0.5)) {
        onExpandChangeRef.current?.(true);
      } else if (allowExpand && expanded && currentY >= 48) {
        onExpandChangeRef.current?.(false);
      }
    },
    [allowExpand, expanded, reset]
  );

  const backdropOpacity = Math.max(0, Math.min(1, 1 - Math.max(0, dragY) / 360));

  return {
    dragY,
    isDragging,
    backdropOpacity,
    handlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel: reset,
    },
  };
}
