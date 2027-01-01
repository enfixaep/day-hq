import { useCallback, useEffect, useRef, useState } from 'react';

export type FocusPresetMins = 10 | 25 | 45;

export interface FocusTimerController {
  activeTaskId: string | null;
  activeTaskTitle: string;
  presetMins: FocusPresetMins;
  remainingSec: number;
  running: boolean;
  focusDoneBanner: boolean;
  hasActiveSession: boolean;
  toggleForTask: (taskId: string, taskTitle: string) => void;
  toggleCurrent: () => void;
  selectPreset: (mins: FocusPresetMins) => void;
  reset: (mins?: FocusPresetMins) => void;
  finishEarly: () => void;
  clearSession: () => void;
}

export const FOCUS_SESSION_KEY = 'day_hq_focus_session_v1';
export const FOCUS_CREDITED_KEY = 'day_hq_focus_credited_v1';

interface PersistedFocusSession {
  sessionId: string;
  activeTaskId: string | null;
  activeTaskTitle: string;
  presetMins: FocusPresetMins;
  remainingSec: number;
  running: boolean;
  endTimestamp: number | null;
}

function genSessionId(): string {
  return `foc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function loadPersistedFocusSession(): PersistedFocusSession | null {
  try {
    const raw = localStorage.getItem(FOCUS_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedFocusSession>;
    const preset: FocusPresetMins =
      parsed.presetMins === 10 || parsed.presetMins === 45 ? parsed.presetMins : 25;
    return {
      sessionId: typeof parsed.sessionId === 'string' && parsed.sessionId ? parsed.sessionId : genSessionId(),
      activeTaskId: typeof parsed.activeTaskId === 'string' ? parsed.activeTaskId : null,
      activeTaskTitle: typeof parsed.activeTaskTitle === 'string' ? parsed.activeTaskTitle : '',
      presetMins: preset,
      remainingSec:
        typeof parsed.remainingSec === 'number' && Number.isFinite(parsed.remainingSec)
          ? Math.max(0, Math.round(parsed.remainingSec))
          : preset * 60,
      running: Boolean(parsed.running),
      endTimestamp:
        typeof parsed.endTimestamp === 'number' && Number.isFinite(parsed.endTimestamp)
          ? parsed.endTimestamp
          : null,
    };
  } catch {
    return null;
  }
}

export function savePersistedFocusSession(session: PersistedFocusSession | null): void {
  try {
    if (!session) {
      localStorage.removeItem(FOCUS_SESSION_KEY);
    } else {
      localStorage.setItem(FOCUS_SESSION_KEY, JSON.stringify(session));
    }
  } catch {
    // ignore storage errors
  }
}

export function hasCreditedSession(sessionId: string): boolean {
  if (!sessionId) return false;
  try {
    const raw = localStorage.getItem(FOCUS_CREDITED_KEY);
    if (!raw) return false;
    const list = JSON.parse(raw);
    return Array.isArray(list) && list.includes(sessionId);
  } catch {
    return false;
  }
}

export function markSessionCredited(sessionId: string): boolean {
  if (!sessionId) return false;
  try {
    const raw = localStorage.getItem(FOCUS_CREDITED_KEY);
    const list: string[] = raw ? JSON.parse(raw) : [];
    const safeList = Array.isArray(list) ? list : [];
    if (safeList.includes(sessionId)) return false;
    const next = [...safeList, sessionId].slice(-50);
    localStorage.setItem(FOCUS_CREDITED_KEY, JSON.stringify(next));
    return true;
  } catch {
    return true;
  }
}

export function safeVibrate(pattern: number | number[]): boolean {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
      return false;
    }
    const nav = navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } };
    if (nav.userActivation && nav.userActivation.hasBeenActive === false) {
      return false;
    }
    return Boolean(navigator.vibrate(pattern));
  } catch {
    return false;
  }
}

function playGentleChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.16;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.14, start + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.75);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.8);
    });
  } catch {
    // Audio optional on restricted devices
  }
}

export function useFocusTimer(
  onFocusCompleted: (taskId: string | null, mins: number) => void
): FocusTimerController {
  const initial = loadPersistedFocusSession();
  const initialRemaining =
    initial && initial.running && initial.endTimestamp
      ? Math.max(0, Math.round((initial.endTimestamp - Date.now()) / 1000))
      : initial?.remainingSec ?? 25 * 60;

  const [activeTaskId, setActiveTaskId] = useState<string | null>(initial?.activeTaskId ?? null);
  const [activeTaskTitle, setActiveTaskTitle] = useState(initial?.activeTaskTitle ?? '');
  const [presetMins, setPresetMins] = useState<FocusPresetMins>(initial?.presetMins ?? 25);
  const [remainingSec, setRemainingSec] = useState(initialRemaining);
  const [running, setRunning] = useState(Boolean(initial?.running && initial?.endTimestamp));
  const [focusDoneBanner, setFocusDoneBanner] = useState(false);

  const sessionIdRef = useRef<string>(initial?.sessionId || genSessionId());
  const endTimestampRef = useRef<number | null>(
    initial?.running && initial?.endTimestamp ? initial.endTimestamp : null
  );
  const activeTaskIdRef = useRef<string | null>(activeTaskId);
  activeTaskIdRef.current = activeTaskId;
  const activeTaskTitleRef = useRef<string>(activeTaskTitle);
  activeTaskTitleRef.current = activeTaskTitle;
  const presetMinsRef = useRef<FocusPresetMins>(presetMins);
  presetMinsRef.current = presetMins;

  const persistState = useCallback(
    (
      nextRunning: boolean,
      nextRemaining: number,
      nextEndTs: number | null,
      nextTaskId: string | null = activeTaskIdRef.current,
      nextTaskTitle: string = activeTaskTitleRef.current,
      nextPreset: FocusPresetMins = presetMinsRef.current
    ) => {
      savePersistedFocusSession({
        sessionId: sessionIdRef.current,
        activeTaskId: nextTaskId,
        activeTaskTitle: nextTaskTitle,
        presetMins: nextPreset,
        remainingSec: nextRemaining,
        running: nextRunning,
        endTimestamp: nextEndTs,
      });
    },
    []
  );

  const finalizeSessionOnce = useCallback(() => {
    const sid = sessionIdRef.current;
    endTimestampRef.current = null;
    setRunning(false);
    setRemainingSec(0);
    setFocusDoneBanner(true);
    persistState(false, 0, null);
    if (!hasCreditedSession(sid) && markSessionCredited(sid)) {
      playGentleChime();
      safeVibrate([15, 40, 15]);
      onFocusCompleted(activeTaskIdRef.current, presetMinsRef.current);
    }
  }, [onFocusCompleted, persistState]);

  useEffect(() => {
    if (!running) return;
    const tick = () => {
      if (!endTimestampRef.current) return;
      const left = Math.max(0, Math.round((endTimestampRef.current - Date.now()) / 1000));
      setRemainingSec(left);
      if (left <= 0) {
        finalizeSessionOnce();
      }
    };
    // Immediate tick on mount/resume so expired sessions after SW update/reload finish cleanly once
    tick();
    const id = window.setInterval(tick, 500);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [running, finalizeSessionOnce]);

  const toggleForTask = useCallback(
    (taskId: string, taskTitle: string) => {
      if (running && activeTaskId === taskId) {
        const left = endTimestampRef.current
          ? Math.max(0, Math.round((endTimestampRef.current - Date.now()) / 1000))
          : remainingSec;
        setRemainingSec(left);
        endTimestampRef.current = null;
        setRunning(false);
        persistState(false, left, null, taskId, taskTitle, presetMins);
        return;
      }
      const switching = activeTaskId !== taskId;
      const startingFresh = switching || remainingSec <= 0;
      if (startingFresh) {
        sessionIdRef.current = genSessionId();
      }
      const startFrom = startingFresh ? presetMins * 60 : remainingSec;
      const endTs = Date.now() + startFrom * 1000;
      setActiveTaskId(taskId);
      setActiveTaskTitle(taskTitle);
      setRemainingSec(startFrom);
      endTimestampRef.current = endTs;
      setFocusDoneBanner(false);
      setRunning(true);
      persistState(true, startFrom, endTs, taskId, taskTitle, presetMins);
    },
    [running, activeTaskId, remainingSec, presetMins, persistState]
  );

  const toggleCurrent = useCallback(() => {
    if (!activeTaskId) return;
    toggleForTask(activeTaskId, activeTaskTitle);
  }, [activeTaskId, activeTaskTitle, toggleForTask]);

  const selectPreset = useCallback(
    (mins: FocusPresetMins) => {
      const isMidSession =
        running ||
        (activeTaskIdRef.current !== null &&
          remainingSec > 0 &&
          remainingSec < presetMinsRef.current * 60);
      setPresetMins(mins);
      if (!isMidSession) {
        sessionIdRef.current = genSessionId();
        endTimestampRef.current = null;
        setRemainingSec(mins * 60);
        setFocusDoneBanner(false);
        persistState(false, mins * 60, null, activeTaskIdRef.current, activeTaskTitleRef.current, mins);
      } else {
        // Never reset a running or paused session when changing the preset choice
        persistState(running, remainingSec, endTimestampRef.current, activeTaskIdRef.current, activeTaskTitleRef.current, mins);
      }
    },
    [running, remainingSec, persistState]
  );

  const finishEarly = useCallback(() => {
    const sid = sessionIdRef.current;
    const elapsedSec = Math.max(0, presetMinsRef.current * 60 - remainingSec);
    const creditMins = elapsedSec >= 60 ? Math.max(1, Math.round(elapsedSec / 60)) : 0;
    const tid = activeTaskIdRef.current;
    endTimestampRef.current = null;
    setRunning(false);
    setRemainingSec(presetMinsRef.current * 60);
    setActiveTaskId(null);
    setActiveTaskTitle('');
    setFocusDoneBanner(false);
    savePersistedFocusSession(null);
    if (creditMins > 0 && !hasCreditedSession(sid) && markSessionCredited(sid)) {
      onFocusCompleted(tid, creditMins);
    }
  }, [remainingSec, onFocusCompleted]);

  const reset = useCallback(
    (mins: FocusPresetMins = presetMins) => {
      sessionIdRef.current = genSessionId();
      endTimestampRef.current = null;
      setRunning(false);
      setPresetMins(mins);
      setRemainingSec(mins * 60);
      setFocusDoneBanner(false);
      persistState(false, mins * 60, null, activeTaskIdRef.current, activeTaskTitleRef.current, mins);
    },
    [presetMins, persistState]
  );

  const clearSession = useCallback(() => {
    sessionIdRef.current = genSessionId();
    endTimestampRef.current = null;
    setRunning(false);
    setActiveTaskId(null);
    setActiveTaskTitle('');
    setRemainingSec(presetMins * 60);
    setFocusDoneBanner(false);
    savePersistedFocusSession(null);
  }, [presetMins]);

  const hasActiveSession =
    running || (activeTaskId !== null && remainingSec > 0 && remainingSec < presetMins * 60);

  return {
    activeTaskId,
    activeTaskTitle,
    presetMins,
    remainingSec,
    running,
    focusDoneBanner,
    hasActiveSession,
    toggleForTask,
    toggleCurrent,
    selectPreset,
    reset,
    finishEarly,
    clearSession,
  };
}
