import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarDays,
  CalendarRange,
  CheckCircle2,
  Inbox,
  Keyboard,
  Moon,
  Plus,
  RefreshCw,
  Settings,
  Sun,
} from 'lucide-react';
import { TaskTag } from '../types';

export interface CommandItem {
  id: string;
  label: string;
  hotkey?: string;
  Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  hasCloudConfig: boolean;
  isDark: boolean;
  onQuickAdd: (text: string, autoPlace: boolean, tag: TaskTag) => void;
  onNavigate: (tab: 'today' | 'schedule' | 'deadlines' | 'inbox') => void;
  onOpenEveningCheckIn: () => void;
  onSyncNow: () => void;
  onOpenSettings: () => void;
  onOpenShortcutsHelp?: () => void;
  onOpenQuickCapture?: () => void;
  onToggleTheme: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  hasCloudConfig,
  isDark,
  onQuickAdd,
  onNavigate,
  onOpenEveningCheckIn,
  onSyncNow,
  onOpenSettings,
  onOpenShortcutsHelp,
  onOpenQuickCapture,
  onToggleTheme,
}) => {
  const [query, setQuery] = useState('');
  const [autoPlace, setAutoPlace] = useState(true);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const commands = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [
      { id: 'nav-today', label: 'Перейти: Сегодня', hotkey: '1', Icon: CheckCircle2, run: () => onNavigate('today') },
      { id: 'nav-schedule', label: 'Перейти: Расписание', hotkey: '2', Icon: CalendarDays, run: () => onNavigate('schedule') },
      { id: 'nav-deadlines', label: 'Перейти: Дедлайны и учёба', hotkey: '3', Icon: CalendarRange, run: () => onNavigate('deadlines') },
      { id: 'nav-inbox', label: 'Перейти: Входящие и память', hotkey: '4', Icon: Inbox, run: () => onNavigate('inbox') },
      ...(onOpenQuickCapture
        ? [{ id: 'new-capture', label: 'Новая запись', hotkey: 'N', Icon: Plus, run: onOpenQuickCapture }]
        : []),
      { id: 'evening', label: 'Открыть «Итог дня»', Icon: Moon, run: onOpenEveningCheckIn },
      { id: 'settings', label: 'Открыть настройки', Icon: Settings, run: onOpenSettings },
      ...(onOpenShortcutsHelp
        ? [{ id: 'help-keys', label: 'Горячие клавиши', hotkey: '?', Icon: Keyboard, run: onOpenShortcutsHelp }]
        : []),
      {
        id: 'theme',
        label: isDark ? 'Переключить на светлую тему' : 'Переключить на тёмную тему',
        Icon: isDark ? Sun : Moon,
        run: onToggleTheme,
      },
    ];
    if (hasCloudConfig) {
      const insertAt = list.findIndex((i) => i.id === 'settings');
      list.splice(insertAt >= 0 ? insertAt : 5, 0, {
        id: 'sync',
        label: 'Синхронизировать с облаком',
        hotkey: 'R',
        Icon: RefreshCw,
        run: onSyncNow,
      });
    }
    return list;
  }, [
    hasCloudConfig,
    isDark,
    onNavigate,
    onOpenEveningCheckIn,
    onOpenQuickCapture,
    onOpenSettings,
    onOpenShortcutsHelp,
    onSyncNow,
    onToggleTheme,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) => c.label.toLowerCase().includes(q));
  }, [commands, query]);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    setQuery('');
    setSelectedIdx(0);

    const rafId = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });

    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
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

    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', onWindowKeyDown, true);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) {
        prev.focus();
      }
    };
  }, [open, onClose]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!open) return null;

  const trimmed = query.trim();

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const totalRows = (trimmed ? 1 : 0) + filtered.length;
    if (e.key === 'ArrowDown' && totalRows > 0) {
      e.preventDefault();
      setSelectedIdx((i) => (i + 1) % totalRows);
      return;
    }
    if (e.key === 'ArrowUp' && totalRows > 0) {
      e.preventDefault();
      setSelectedIdx((i) => (i - 1 + totalRows) % totalRows);
      return;
    }
    if (e.key === 'Enter') {
      const active = document.activeElement as HTMLElement | null;
      // Allow explicit Enter activation on focused buttons (e.g. mode toggle or command item)
      if (active && active.tagName === 'BUTTON') return;
      e.preventDefault();
      if (trimmed && (selectedIdx === 0 || filtered.length === 0)) {
        onQuickAdd(trimmed, e.shiftKey ? false : autoPlace, 'Учёба');
        onClose();
        return;
      }
      const cmdIdx = trimmed ? selectedIdx - 1 : selectedIdx;
      const target = filtered[cmdIdx];
      if (target) {
        target.run();
        onClose();
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-black/40 backdrop-blur-[1.5px] animate-fade-in"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Быстрая команда"
        tabIndex={-1}
        className="w-full max-w-lg rounded-[18px] border border-[var(--border)] bg-[var(--bg-elevated)] shadow-pop overflow-hidden focus:outline-none"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-[var(--border)]">
          <Plus className="w-4 h-4 text-[var(--text-tertiary)] shrink-0" strokeWidth={1.75} />
          <input
            ref={inputRef}
            type="text"
            placeholder="Добавить дело или найти команду..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="flex-1 bg-transparent text-[var(--text)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setAutoPlace((v) => !v)}
            title="Переключить назначение"
            className="min-h-[32px] px-2.5 py-1 rounded-[8px] bg-[var(--bg-subtle)] text-[12px] font-medium text-[var(--text-secondary)] shrink-0"
          >
            {autoPlace ? 'В план' : 'Во входящие'}
          </button>
        </div>

        <div className="max-h-[320px] overflow-y-auto p-2 space-y-1">
          {trimmed && (
            <button
              type="button"
              onClick={() => {
                onQuickAdd(trimmed, autoPlace, 'Учёба');
                onClose();
              }}
              className={`w-full px-3 py-2.5 rounded-xl flex items-center justify-between gap-2 text-left text-[13.5px] transition-colors ${
                selectedIdx === 0
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                  : 'text-[var(--text)] hover:bg-[var(--bg-subtle)]'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                <Plus className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                <span className="truncate">
                  {autoPlace ? `Добавить в план: «${trimmed}»` : `Во входящие: «${trimmed}»`}
                </span>
              </span>
              <kbd className="font-mono-num text-[11px] text-[var(--text-tertiary)] shrink-0">Enter</kbd>
            </button>
          )}

          {filtered.map((item, idx) => {
            const rowIndex = trimmed ? idx + 1 : idx;
            const active = selectedIdx === rowIndex;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  item.run();
                  onClose();
                }}
                className={`w-full px-3 py-2.5 rounded-xl flex items-center justify-between gap-2 text-left text-[13.5px] transition-colors ${
                  active
                    ? 'bg-[var(--bg-subtle)] text-[var(--text)] font-medium'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/60'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <item.Icon className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.hotkey && (
                  <kbd className="font-mono-num px-1.5 py-0.5 rounded border border-[var(--border)] bg-[var(--bg)] text-[11px] text-[var(--text-tertiary)]">
                    {item.hotkey}
                  </kbd>
                )}
              </button>
            );
          })}
        </div>

        <div className="px-4 py-2 border-t border-[var(--border)] bg-[var(--bg)]/60 flex items-center justify-between text-[11px] text-[var(--text-tertiary)]">
          <span>Enter — выполнить · Shift+Enter — во входящие</span>
          <span>Tab — фокус · Esc — закрыть</span>
        </div>
      </div>
    </div>
  );
};
