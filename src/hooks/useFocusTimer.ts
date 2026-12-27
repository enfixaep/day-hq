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
  reset: (mins?: FocusPresetMins) => void;
  clearSession: () => void;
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
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [activeTaskTitle, setActiveTaskTitle] = useState('');
  const [presetMins, setPresetMins] = useState<FocusPresetMins>(25);
  const [remainingSec, setRemainingSec] = useState(25 * 60);
  const [running, setRunning] = useState(false);
  const [focusDoneBanner, setFocusDoneBanner] = useState(false);
  const endTimestampRef = useRef<number | null>(null);
  const activeTaskIdRef = useRef<string | null>(null);
  activeTaskIdRef.current = activeTaskId;
  const presetMinsRef = useRef<FocusPresetMins>(25);
  presetMinsRef.current = presetMins;

  useEffect(() => {
    if (!running) return;
    const tick = () => {
      if (!endTimestampRef.current) return;
      const left = Math.max(0, Math.round((endTimestampRef.current - Date.now()) / 1000));
      setRemainingSec(left);
      if (left <= 0) {
        endTimestampRef.current = null;
        setRunning(false);
        setFocusDoneBanner(true);
        playGentleChime();
        try {
          navigator.vibrate?.([15, 40, 15]);
        } catch {
          // ignore
        }
        onFocusCompleted(activeTaskIdRef.current, presetMinsRef.current);
      }
    };
    const id = window.setInterval(tick, 500);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [running, onFocusCompleted]);

  const toggleForTask = useCallback(
    (taskId: string, taskTitle: string) => {
      if (running && activeTaskId === taskId) {
        if (endTimestampRef.current) {
          setRemainingSec(Math.max(0, Math.round((endTimestampRef.current - Date.now()) / 1000)));
        }
        endTimestampRef.current = null;
        setRunning(false);
        return;
      }
      const switching = activeTaskId !== taskId;
      const startFrom = switching || remainingSec <= 0 ? presetMins * 60 : remainingSec;
      setActiveTaskId(taskId);
      setActiveTaskTitle(taskTitle);
      setRemainingSec(startFrom);
      endTimestampRef.current = Date.now() + startFrom * 1000;
      setFocusDoneBanner(false);
      setRunning(true);
    },
    [running, activeTaskId, remainingSec, presetMins]
  );

  const toggleCurrent = useCallback(() => {
    if (!activeTaskId) return;
    toggleForTask(activeTaskId, activeTaskTitle);
  }, [activeTaskId, activeTaskTitle, toggleForTask]);

  const reset = useCallback(
    (mins: FocusPresetMins = presetMins) => {
      endTimestampRef.current = null;
      setRunning(false);
      setPresetMins(mins);
      setRemainingSec(mins * 60);
      setFocusDoneBanner(false);
    },
    [presetMins]
  );

  const clearSession = useCallback(() => {
    endTimestampRef.current = null;
    setRunning(false);
    setActiveTaskId(null);
    setActiveTaskTitle('');
    setRemainingSec(presetMins * 60);
    setFocusDoneBanner(false);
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
    reset,
    clearSession,
  };
}
