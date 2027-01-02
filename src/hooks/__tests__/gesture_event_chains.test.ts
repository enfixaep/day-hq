import type React from 'react';
import { describe, expect, it, vi } from 'vitest';

type EffectEntry = {
  deps?: readonly unknown[];
  cleanup?: (() => void) | void;
};

interface HookInstance<T> {
  states: unknown[];
  refs: Array<{ current: unknown }>;
  callbacks: Array<{ fn: Function; deps?: readonly unknown[] }>;
  effects: EffectEntry[];
  stateCursor: number;
  refCursor: number;
  cbCursor: number;
  effectCursor: number;
  pendingEffects: Array<{ idx: number; fn: () => (() => void) | void; deps?: readonly unknown[] }>;
  renderFn: () => T;
  current: T;
  rendering: boolean;
  dirty: boolean;
}

let activeInstance: HookInstance<unknown> | null = null;

function depsChanged(prev?: readonly unknown[], next?: readonly unknown[]): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

function renderInstance<T>(inst: HookInstance<T>): T {
  if (inst.rendering) {
    inst.dirty = true;
    return inst.current;
  }
  do {
    inst.dirty = false;
    inst.rendering = true;
    inst.stateCursor = 0;
    inst.refCursor = 0;
    inst.cbCursor = 0;
    inst.effectCursor = 0;
    inst.pendingEffects = [];
    const prev = activeInstance;
    activeInstance = inst as HookInstance<unknown>;
    try {
      inst.current = inst.renderFn();
    } finally {
      activeInstance = prev;
      inst.rendering = false;
    }
    const effectsToRun = inst.pendingEffects;
    inst.pendingEffects = [];
    for (const eff of effectsToRun) {
      const existing = inst.effects[eff.idx];
      if (!existing || depsChanged(existing.deps, eff.deps)) {
        if (existing?.cleanup) existing.cleanup();
        const cleanup = eff.fn();
        inst.effects[eff.idx] = { deps: eff.deps, cleanup };
      }
    }
  } while (inst.dirty);
  return inst.current;
}

vi.mock('react', () => ({
  useState<S>(initial: S | (() => S)): [S, (next: S | ((prev: S) => S)) => void] {
    const inst = activeInstance;
    if (!inst) throw new Error('useState called outside render');
    const idx = inst.stateCursor++;
    if (!(idx in inst.states)) {
      inst.states[idx] = typeof initial === 'function' ? (initial as () => S)() : initial;
    }
    const setState = (next: S | ((prev: S) => S)) => {
      const prevVal = inst.states[idx] as S;
      const resolved = typeof next === 'function' ? (next as (p: S) => S)(prevVal) : next;
      if (!Object.is(prevVal, resolved)) {
        inst.states[idx] = resolved;
        renderInstance(inst);
      }
    };
    return [inst.states[idx] as S, setState];
  },
  useRef<T>(initial: T): { current: T } {
    const inst = activeInstance;
    if (!inst) throw new Error('useRef called outside render');
    const idx = inst.refCursor++;
    if (!(idx in inst.refs)) {
      inst.refs[idx] = { current: initial };
    }
    return inst.refs[idx] as { current: T };
  },
  useCallback<T extends Function>(fn: T, deps?: readonly unknown[]): T {
    const inst = activeInstance;
    if (!inst) throw new Error('useCallback called outside render');
    const idx = inst.cbCursor++;
    const existing = inst.callbacks[idx];
    if (!existing || depsChanged(existing.deps, deps)) {
      inst.callbacks[idx] = { fn, deps };
    }
    return inst.callbacks[idx].fn as T;
  },
  useEffect(fn: () => (() => void) | void, deps?: readonly unknown[]): void {
    const inst = activeInstance;
    if (!inst) throw new Error('useEffect called outside render');
    const idx = inst.effectCursor++;
    inst.pendingEffects.push({ idx, fn, deps });
  },
}));

import { useSheetDrag, type UseSheetDragOptions } from '../useSheetDrag';
import { useHorizontalSwipe, type UseHorizontalSwipeOptions } from '../useHorizontalSwipe';

function mountHook<T>(renderFn: () => T) {
  const inst: HookInstance<T> = {
    states: [],
    refs: [],
    callbacks: [],
    effects: [],
    stateCursor: 0,
    refCursor: 0,
    cbCursor: 0,
    effectCursor: 0,
    pendingEffects: [],
    renderFn,
    current: undefined as unknown as T,
    rendering: false,
    dirty: false,
  };
  renderInstance(inst);
  return {
    get current() {
      return inst.current;
    },
    rerender(nextRenderFn?: () => T) {
      if (nextRenderFn) inst.renderFn = nextRenderFn;
      return renderInstance(inst);
    },
    unmount() {
      for (const eff of inst.effects) {
        if (eff?.cleanup) eff.cleanup();
      }
    },
  };
}

function makeTouchEvent(
  phase: 'start' | 'move' | 'end',
  clientX: number,
  clientY: number,
  timeStamp: number | undefined,
  opts?: { height?: number; target?: unknown }
): React.TouchEvent {
  const point = { clientX, clientY };
  const height = opts?.height ?? 400;
  return {
    timeStamp,
    touches: phase === 'end' ? [] : [point],
    changedTouches: [point],
    target: opts?.target ?? { closest: () => null },
    currentTarget: {
      getBoundingClientRect: () => ({ height }),
    },
  } as unknown as React.TouchEvent;
}

function createSheetHarness(
  overrides: Partial<UseSheetDragOptions> = {},
  scrollOpts?: { scrollTop?: number; containsTarget?: boolean }
) {
  const onClose = vi.fn();
  const onExpandChange = vi.fn();
  const scrollNode = {
    scrollTop: scrollOpts?.scrollTop ?? 0,
    contains: () => Boolean(scrollOpts?.containsTarget),
  };
  const scrollRef = {
    current: scrollNode as unknown as HTMLElement,
  };
  const hook = mountHook(() =>
    useSheetDrag({
      open: true,
      onClose,
      onExpandChange,
      scrollRef,
      ...overrides,
    })
  );
  return { hook, onClose, onExpandChange, scrollRef, scrollNode };
}

function createSwipeHarness(overrides: Partial<UseHorizontalSwipeOptions> = {}) {
  const onSwipeLeft = vi.fn();
  const onSwipeRight = vi.fn();
  const hook = mountHook(() =>
    useHorizontalSwipe({
      onSwipeLeft,
      onSwipeRight,
      enabled: true,
      ...overrides,
    })
  );
  return { hook, onSwipeLeft, onSwipeRight };
}

describe('Gesture event chains — baseline 4 cases', () => {
  it('panel down fast (100 -> 140 -> 141): calls onClose exactly once', () => {
    const { hook, onClose } = createSheetHarness();
    hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 132, 140));
    hook.current.handlers.onTouchEnd(makeTouchEvent('end', 150, 132, 141));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(hook.current.dragY).toBe(0);
    expect(hook.current.isDragging).toBe(false);
  });

  it('panel down paused (100 -> 140 -> 1340): does NOT call onClose and keeps panel open', () => {
    const { hook, onClose } = createSheetHarness();
    hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 132, 140));
    hook.current.handlers.onTouchEnd(makeTouchEvent('end', 150, 132, 1340));

    expect(onClose).toHaveBeenCalledTimes(0);
    expect(hook.current.dragY).toBe(0);
    expect(hook.current.isDragging).toBe(false);
  });

  it('day left fast (100 -> 140 -> 141): calls onSwipeLeft exactly once', () => {
    const { hook, onSwipeLeft, onSwipeRight } = createSwipeHarness();
    hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    hook.current.handlers.onTouchMove(makeTouchEvent('move', 118, 100, 140));
    hook.current.handlers.onTouchEnd(makeTouchEvent('end', 118, 100, 141));

    expect(onSwipeLeft).toHaveBeenCalledTimes(1);
    expect(onSwipeRight).toHaveBeenCalledTimes(0);
    expect(hook.current.offsetX).toBe(0);
    expect(hook.current.isDragging).toBe(false);
  });

  it('day left paused (100 -> 140 -> 1340): calls neither callback and keeps date unchanged', () => {
    const { hook, onSwipeLeft, onSwipeRight } = createSwipeHarness();
    hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    hook.current.handlers.onTouchMove(makeTouchEvent('move', 118, 100, 140));
    hook.current.handlers.onTouchEnd(makeTouchEvent('end', 118, 100, 1340));

    expect(onSwipeLeft).toHaveBeenCalledTimes(0);
    expect(onSwipeRight).toHaveBeenCalledTimes(0);
    expect(hook.current.offsetX).toBe(0);
    expect(hook.current.isDragging).toBe(false);
  });
});

describe('Gesture event chains — mirror, expand, boundaries, distance, cancel, scroll', () => {
  it('mirror swipe right: fast commits onSwipeRight once; paused commits neither', () => {
    const fast = createSwipeHarness();
    fast.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    fast.hook.current.handlers.onTouchMove(makeTouchEvent('move', 182, 100, 140));
    fast.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 182, 100, 141));
    expect(fast.onSwipeRight).toHaveBeenCalledTimes(1);
    expect(fast.onSwipeLeft).toHaveBeenCalledTimes(0);
    expect(fast.hook.current.offsetX).toBe(0);

    const paused = createSwipeHarness();
    paused.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    paused.hook.current.handlers.onTouchMove(makeTouchEvent('move', 182, 100, 140));
    paused.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 182, 100, 1340));
    expect(paused.onSwipeRight).toHaveBeenCalledTimes(0);
    expect(paused.onSwipeLeft).toHaveBeenCalledTimes(0);
    expect(paused.hook.current.offsetX).toBe(0);
  });

  it('panel upward expand: fast flick expands, paused flick does not, long drag expands even after pause', () => {
    const fast = createSheetHarness({ allowExpand: true, expanded: false });
    fast.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 300, 100));
    fast.hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 268, 140));
    fast.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 150, 268, 141));
    expect(fast.onExpandChange).toHaveBeenCalledTimes(1);
    expect(fast.onExpandChange).toHaveBeenCalledWith(true);
    expect(fast.onClose).toHaveBeenCalledTimes(0);

    const paused = createSheetHarness({ allowExpand: true, expanded: false });
    paused.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 300, 100));
    paused.hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 268, 140));
    paused.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 150, 268, 1340));
    expect(paused.onExpandChange).toHaveBeenCalledTimes(0);
    expect(paused.onClose).toHaveBeenCalledTimes(0);

    const longDrag = createSheetHarness({ allowExpand: true, expanded: false });
    longDrag.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 350, 100));
    longDrag.hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 100, 140));
    longDrag.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 150, 100, 1340));
    expect(longDrag.onExpandChange).toHaveBeenCalledTimes(1);
    expect(longDrag.onExpandChange).toHaveBeenCalledWith(true);
  });

  it('freshness threshold boundary 99 / 100 / 101 ms for both axes', () => {
    for (const [pauseMs, expected] of [
      [99, 1],
      [100, 0],
      [101, 0],
    ] as const) {
      const sheet = createSheetHarness();
      sheet.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
      sheet.hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 132, 140));
      sheet.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 150, 132, 140 + pauseMs));
      expect(sheet.onClose).toHaveBeenCalledTimes(expected);

      const swipe = createSwipeHarness();
      swipe.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
      swipe.hook.current.handlers.onTouchMove(makeTouchEvent('move', 118, 100, 140));
      swipe.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 118, 100, 140 + pauseMs));
      expect(swipe.onSwipeLeft).toHaveBeenCalledTimes(expected);
    }
  });

  it('supports 0 as a valid timestamp and rejects unreliable/missing end timestamps without false impulse', () => {
    const zeroFast = createSwipeHarness();
    zeroFast.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 0));
    zeroFast.hook.current.handlers.onTouchMove(makeTouchEvent('move', 118, 100, 40));
    zeroFast.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 118, 100, 41));
    expect(zeroFast.onSwipeLeft).toHaveBeenCalledTimes(1);

    const zeroPaused = createSwipeHarness();
    zeroPaused.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 0));
    zeroPaused.hook.current.handlers.onTouchMove(makeTouchEvent('move', 118, 100, 40));
    zeroPaused.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 118, 100, 140));
    expect(zeroPaused.onSwipeLeft).toHaveBeenCalledTimes(0);

    const missingEndTs = createSheetHarness();
    missingEndTs.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    missingEndTs.hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 132, 140));
    missingEndTs.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 150, 132, undefined));
    expect(missingEndTs.onClose).toHaveBeenCalledTimes(0);

    const backwardEndTs = createSwipeHarness();
    backwardEndTs.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    backwardEndTs.hook.current.handlers.onTouchMove(makeTouchEvent('move', 118, 100, 140));
    backwardEndTs.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 118, 100, 130));
    expect(backwardEndTs.onSwipeLeft).toHaveBeenCalledTimes(0);
  });

  it('long gestures still commit by distance after a long pause (80px swipe, 140px sheet)', () => {
    const swipeLeft = createSwipeHarness();
    swipeLeft.hook.current.handlers.onTouchStart(makeTouchEvent('start', 200, 100, 100));
    swipeLeft.hook.current.handlers.onTouchMove(makeTouchEvent('move', 120, 100, 140));
    swipeLeft.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 120, 100, 1340));
    expect(swipeLeft.onSwipeLeft).toHaveBeenCalledTimes(1);

    const swipeRight = createSwipeHarness();
    swipeRight.hook.current.handlers.onTouchStart(makeTouchEvent('start', 100, 100, 100));
    swipeRight.hook.current.handlers.onTouchMove(makeTouchEvent('move', 180, 100, 140));
    swipeRight.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 180, 100, 1340));
    expect(swipeRight.onSwipeRight).toHaveBeenCalledTimes(1);

    const sheet = createSheetHarness();
    sheet.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    sheet.hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 240, 140));
    sheet.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 150, 240, 1340));
    expect(sheet.onClose).toHaveBeenCalledTimes(1);
  });

  it('slow short movement does not trigger on either axis', () => {
    const sheet = createSheetHarness();
    sheet.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    sheet.hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 132, 400));
    sheet.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 150, 132, 401));
    expect(sheet.onClose).toHaveBeenCalledTimes(0);

    const swipe = createSwipeHarness();
    swipe.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    swipe.hook.current.handlers.onTouchMove(makeTouchEvent('move', 118, 100, 400));
    swipe.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 118, 100, 401));
    expect(swipe.onSwipeLeft).toHaveBeenCalledTimes(0);
    expect(swipe.onSwipeRight).toHaveBeenCalledTimes(0);
  });

  it('direction reversal mid-gesture prevents false commit and respects final direction', () => {
    const cancelledByReverse = createSwipeHarness();
    cancelledByReverse.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    cancelledByReverse.hook.current.handlers.onTouchMove(makeTouchEvent('move', 110, 100, 140));
    cancelledByReverse.hook.current.handlers.onTouchMove(makeTouchEvent('move', 145, 100, 180));
    cancelledByReverse.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 145, 100, 181));
    expect(cancelledByReverse.onSwipeLeft).toHaveBeenCalledTimes(0);
    expect(cancelledByReverse.onSwipeRight).toHaveBeenCalledTimes(0);

    const reversedRight = createSwipeHarness();
    reversedRight.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    reversedRight.hook.current.handlers.onTouchMove(makeTouchEvent('move', 110, 100, 140));
    reversedRight.hook.current.handlers.onTouchMove(makeTouchEvent('move', 185, 100, 180));
    reversedRight.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 185, 100, 181));
    expect(reversedRight.onSwipeLeft).toHaveBeenCalledTimes(0);
    expect(reversedRight.onSwipeRight).toHaveBeenCalledTimes(1);
  });

  it('touchcancel resets state cleanly without action, and a subsequent gesture works normally', () => {
    const sheet = createSheetHarness();
    sheet.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    sheet.hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 180, 140));
    expect(sheet.hook.current.dragY).toBeGreaterThan(0);
    sheet.hook.current.handlers.onTouchCancel();
    expect(sheet.onClose).toHaveBeenCalledTimes(0);
    expect(sheet.hook.current.dragY).toBe(0);
    expect(sheet.hook.current.isDragging).toBe(false);

    sheet.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 500));
    sheet.hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 132, 540));
    sheet.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 150, 132, 541));
    expect(sheet.onClose).toHaveBeenCalledTimes(1);

    const swipe = createSwipeHarness();
    swipe.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    swipe.hook.current.handlers.onTouchMove(makeTouchEvent('move', 100, 100, 140));
    expect(swipe.hook.current.offsetX).toBeLessThan(0);
    swipe.hook.current.handlers.onTouchCancel();
    expect(swipe.onSwipeLeft).toHaveBeenCalledTimes(0);
    expect(swipe.hook.current.offsetX).toBe(0);
    expect(swipe.hook.current.isDragging).toBe(false);

    swipe.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 500));
    swipe.hook.current.handlers.onTouchMove(makeTouchEvent('move', 118, 100, 540));
    swipe.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 118, 100, 541));
    expect(swipe.onSwipeLeft).toHaveBeenCalledTimes(1);
  });

  it('hold followed by a new fast movement uses the fresh last velocity', () => {
    const sheet = createSheetHarness();
    sheet.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    sheet.hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 116, 140));
    // Hold still until t=700, then flick down 20px in 20ms (1.0 px/ms), release at t=725
    sheet.hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 116, 700));
    sheet.hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 136, 720));
    sheet.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 150, 136, 725));
    expect(sheet.onClose).toHaveBeenCalledTimes(1);

    const swipe = createSwipeHarness();
    swipe.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    swipe.hook.current.handlers.onTouchMove(makeTouchEvent('move', 134, 100, 140));
    swipe.hook.current.handlers.onTouchMove(makeTouchEvent('move', 134, 100, 700));
    swipe.hook.current.handlers.onTouchMove(makeTouchEvent('move', 114, 100, 720));
    swipe.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 114, 100, 725));
    expect(swipe.onSwipeLeft).toHaveBeenCalledTimes(1);
  });

  it('panel does not close when dragging inside scrolled content (scrollTop > 0)', () => {
    const { hook, onClose } = createSheetHarness({}, { scrollTop: 100, containsTarget: true });
    hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 160, 140));
    expect(hook.current.dragY).toBe(0);
    hook.current.handlers.onTouchEnd(makeTouchEvent('end', 150, 160, 141));
    expect(onClose).toHaveBeenCalledTimes(0);
  });

  it('resets offset to 0 and prevents duplicate callback on stray second touchend', () => {
    const sheet = createSheetHarness();
    sheet.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    sheet.hook.current.handlers.onTouchMove(makeTouchEvent('move', 150, 132, 140));
    sheet.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 150, 132, 141));
    sheet.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 150, 132, 142));
    expect(sheet.onClose).toHaveBeenCalledTimes(1);
    expect(sheet.hook.current.dragY).toBe(0);

    const swipe = createSwipeHarness();
    swipe.hook.current.handlers.onTouchStart(makeTouchEvent('start', 150, 100, 100));
    swipe.hook.current.handlers.onTouchMove(makeTouchEvent('move', 118, 100, 140));
    swipe.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 118, 100, 141));
    swipe.hook.current.handlers.onTouchEnd(makeTouchEvent('end', 118, 100, 142));
    expect(swipe.onSwipeLeft).toHaveBeenCalledTimes(1);
    expect(swipe.hook.current.offsetX).toBe(0);
  });
});
