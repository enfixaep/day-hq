import { describe, expect, it } from 'vitest';
import {
  applyRubberBand,
  readEventTimestamp,
  resolveReleaseVelocity,
  shouldDismissSheet,
  VELOCITY_FRESHNESS_MS,
} from '../useSheetDrag';
import { shouldCommitHorizontalSwipe } from '../useHorizontalSwipe';

describe('applyRubberBand', () => {
  it('returns 0 for zero delta or non-positive bounds', () => {
    expect(applyRubberBand(0, 100, 0.55)).toBe(0);
    expect(applyRubberBand(50, 0, 0.55)).toBe(0);
    expect(applyRubberBand(50, -10, 0.55)).toBe(0);
    expect(applyRubberBand(50, 100, 0)).toBe(0);
  });

  it('preserves sign and is symmetric', () => {
    const pos = applyRubberBand(80, 100, 0.55);
    const neg = applyRubberBand(-80, 100, 0.55);
    expect(pos).toBeGreaterThan(0);
    expect(neg).toBeCloseTo(-pos, 6);
  });

  it('is strictly monotonic and stays strictly below max', () => {
    const a = applyRubberBand(20, 60, 0.55);
    const b = applyRubberBand(100, 60, 0.55);
    const c = applyRubberBand(1000, 60, 0.55);
    expect(a).toBeLessThan(b);
    expect(b).toBeLessThan(c);
    expect(c).toBeLessThan(60);
  });
});

describe('shouldDismissSheet', () => {
  it('never dismisses when offsetY <= 0', () => {
    expect(shouldDismissSheet(0, 1.5, 400)).toBe(false);
    expect(shouldDismissSheet(-40, 2.0, 400)).toBe(false);
  });

  it('dismisses on fast downward flick once past 24px', () => {
    expect(shouldDismissSheet(23, 0.9, 400)).toBe(false);
    expect(shouldDismissSheet(24, 0.55, 400)).toBe(true);
    expect(shouldDismissSheet(36, 0.8, 600)).toBe(true);
  });

  it('dismisses when dragged past max(96px, 28% of sheet height)', () => {
    // 28% of 300 is 84 -> clamped to 96
    expect(shouldDismissSheet(95, 0.1, 300)).toBe(false);
    expect(shouldDismissSheet(96, 0.1, 300)).toBe(true);

    // 28% of 500 is 140
    expect(shouldDismissSheet(139, 0.1, 500)).toBe(false);
    expect(shouldDismissSheet(140, 0.1, 500)).toBe(true);
  });
});

describe('shouldCommitHorizontalSwipe', () => {
  it('returns null for small or slow drags', () => {
    expect(shouldCommitHorizontalSwipe(0, 0)).toBeNull();
    expect(shouldCommitHorizontalSwipe(20, 0.8)).toBeNull();
    expect(shouldCommitHorizontalSwipe(-20, -0.8)).toBeNull();
    expect(shouldCommitHorizontalSwipe(50, 0.2)).toBeNull();
    expect(shouldCommitHorizontalSwipe(-50, -0.2)).toBeNull();
  });

  it('commits right on sufficient positive distance or velocity', () => {
    expect(shouldCommitHorizontalSwipe(64, 0.05)).toBe('right');
    expect(shouldCommitHorizontalSwipe(28, 0.45)).toBe('right');
    expect(shouldCommitHorizontalSwipe(40, 0.7)).toBe('right');
  });

  it('commits left on sufficient negative distance or velocity', () => {
    expect(shouldCommitHorizontalSwipe(-64, -0.05)).toBe('left');
    expect(shouldCommitHorizontalSwipe(-28, -0.45)).toBe('left');
    expect(shouldCommitHorizontalSwipe(-40, -0.7)).toBe('left');
  });
});

describe('readEventTimestamp & resolveReleaseVelocity', () => {
  it('accepts 0 and positive finite timestamps and rejects invalid ones', () => {
    expect(readEventTimestamp({ timeStamp: 0 })).toBe(0);
    expect(readEventTimestamp({ timeStamp: 140.5 })).toBe(140.5);
    expect(readEventTimestamp({ timeStamp: -1 })).toBeNull();
    expect(readEventTimestamp({ timeStamp: Number.NaN })).toBeNull();
    expect(readEventTimestamp({ timeStamp: Number.POSITIVE_INFINITY })).toBeNull();
    expect(readEventTimestamp({})).toBeNull();
    expect(readEventTimestamp(null)).toBeNull();
  });

  it('enforces the 100ms freshness threshold and rejects negative/missing intervals', () => {
    expect(VELOCITY_FRESHNESS_MS).toBe(100);
    expect(resolveReleaseVelocity(0.8, 140, 140)).toBe(0.8);
    expect(resolveReleaseVelocity(0.8, 140, 239)).toBe(0.8);
    expect(resolveReleaseVelocity(0.8, 140, 240)).toBe(0);
    expect(resolveReleaseVelocity(0.8, 140, 241)).toBe(0);
    expect(resolveReleaseVelocity(-0.8, 140, 239)).toBe(-0.8);
    expect(resolveReleaseVelocity(-0.8, 140, 240)).toBe(0);
    expect(resolveReleaseVelocity(0.8, 140, 139)).toBe(0);
    expect(resolveReleaseVelocity(0.8, null, 141)).toBe(0);
    expect(resolveReleaseVelocity(0.8, 140, null)).toBe(0);
  });
});
