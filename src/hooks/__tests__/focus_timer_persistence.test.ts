import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FOCUS_CREDITED_KEY,
  FOCUS_SESSION_KEY,
  hasCreditedSession,
  loadPersistedFocusSession,
  markSessionCredited,
  savePersistedFocusSession,
} from '../useFocusTimer';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
  };
}

describe('FocusTimer persistence & once-only crediting', () => {
  const origLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: origLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it('persists and restores an active focus session across reload/SW update', () => {
    const endTs = Date.now() + 120_000;
    savePersistedFocusSession({
      sessionId: 'foc-test-1',
      activeTaskId: 'tsk-42',
      activeTaskTitle: 'Курсовой проект',
      presetMins: 45,
      remainingSec: 120,
      running: true,
      endTimestamp: endTs,
    });

    const restored = loadPersistedFocusSession();
    expect(restored).not.toBeNull();
    expect(restored!.sessionId).toBe('foc-test-1');
    expect(restored!.activeTaskId).toBe('tsk-42');
    expect(restored!.presetMins).toBe(45);
    expect(restored!.running).toBe(true);
    expect(restored!.endTimestamp).toBe(endTs);
    expect(localStorage.getItem(FOCUS_SESSION_KEY)).toBeTruthy();
  });

  it('credits a completed sessionId strictly once (prevents double credit after reload)', () => {
    expect(hasCreditedSession('foc-once-99')).toBe(false);
    expect(markSessionCredited('foc-once-99')).toBe(true);
    expect(hasCreditedSession('foc-once-99')).toBe(true);
    // Second attempt must return false
    expect(markSessionCredited('foc-once-99')).toBe(false);
    const stored = JSON.parse(localStorage.getItem(FOCUS_CREDITED_KEY) || '[]');
    expect(stored.filter((id: string) => id === 'foc-once-99')).toHaveLength(1);
  });
});
