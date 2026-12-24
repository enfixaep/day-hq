import React, { useState } from 'react';
import {
  ArrowUpRight,
  Bot,
  Cloud,
  CloudOff,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
} from 'lucide-react';
import { AgentLogEntry, InboxItem, SyncStatus, TaskTag } from '../types';

interface InboxSyncViewProps {
  inbox: InboxItem[];
  agentLogs: AgentLogEntry[];
  syncStatus: SyncStatus;
  lastSyncedAt: string | null;
  syncError: string | null;
  hasCloudConfig: boolean;
  lessonsCount: number;
  onAddInbox: (text: string, tag?: TaskTag) => void;
  onPromoteToToday: (inboxId: string) => void;
  onRemoveInbox: (inboxId: string) => void;
  onSyncNow: () => void;
  onOpenSettings: () => void;
}

function formatTimeShort(iso?: string | null): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '—';
  }
}

export const InboxSyncView: React.FC<InboxSyncViewProps> = ({
  inbox,
  agentLogs,
  syncStatus,
  lastSyncedAt,
  syncError,
  hasCloudConfig,
  lessonsCount,
  onAddInbox,
  onPromoteToToday,
  onRemoveInbox,
  onSyncNow,
  onOpenSettings,
}) => {
  const [quickText, setQuickText] = useState('');

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickText.trim()) return;
    onAddInbox(quickText.trim(), 'Учёба');
    setQuickText('');
  };

  return (
    <div className="space-y-6 pb-8">
      {/* 1. Unsorted Inbox */}
      <section>
        <div className="flex items-center justify-between mb-2.5 px-0.5">
          <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Неразобранные входящие ({inbox.length})
          </h2>
          <span className="text-[11.5px] text-[var(--text-tertiary)]">
            1 тап → в свободное окно дня
          </span>
        </div>

        <form onSubmit={handleAdd} className="mb-3 flex gap-2">
          <input
            type="text"
            placeholder="Скинуть напоминание или идею во входящие..."
            value={quickText}
            onChange={(e) => setQuickText(e.target.value)}
            className="flex-1 rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-[var(--text)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            disabled={!quickText.trim()}
            aria-label="Добавить во входящие"
            className="h-11 w-11 shrink-0 rounded-2xl bg-[var(--text)] text-[var(--bg-elevated)] flex items-center justify-center disabled:opacity-30 active:scale-95"
          >
            <Plus className="w-4.5 h-4.5" />
          </button>
        </form>

        {inbox.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border-strong)] px-4 py-7 text-center">
            <p className="text-[14px] text-[var(--text-secondary)]">Входящие чисты</p>
            <p className="text-[12px] text-[var(--text-tertiary)] mt-1">
              Всё разобрано по слотам дня и дедлайнам
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {inbox.map((item) => (
              <div
                key={item.id}
                className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3.5 py-2.5 flex items-center justify-between gap-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[14.5px] text-[var(--text)] leading-snug">{item.text}</div>
                  <div className="flex items-center gap-2 mt-1 text-[11px] text-[var(--text-tertiary)]">
                    {item.tag && <span>{item.tag}</span>}
                    {item.source === 'shortcut' && <span>· Apple Shortcuts</span>}
                    {item.source === 'agent' && <span>· Агент</span>}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => onPromoteToToday(item.id)}
                    className="h-10 px-3 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] text-[12.5px] font-medium flex items-center gap-1 active:scale-95 transition-transform"
                  >
                    <span>В Сегодня</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveInbox(item.id)}
                    aria-label="Удалить"
                    className="h-10 w-9 rounded-xl flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--terra)] active:bg-[var(--bg-subtle)]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 2. Sync & Settings Status Card */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            {hasCloudConfig && syncStatus !== 'offline' ? (
              <Cloud className="w-4.5 h-4.5 text-[var(--accent)]" />
            ) : (
              <CloudOff className="w-4.5 h-4.5 text-[var(--text-tertiary)]" />
            )}
            <div>
              <div className="text-[14px] font-medium text-[var(--text)]">
                {syncStatus === 'syncing'
                  ? 'Синхронизация в фоне...'
                  : syncStatus === 'synced'
                  ? 'Облако подключено (Google Drive)'
                  : syncStatus === 'offline'
                  ? 'Офлайн — изменения сохранены на iPhone'
                  : syncStatus === 'error'
                  ? 'Ошибка связи с облаком'
                  : 'Локальный режим (облако ещё не подключено)'}
              </div>
              <div className="text-[12px] text-[var(--text-tertiary)] tabular-nums">
                {hasCloudConfig
                  ? `Обновлено: ${formatTimeShort(lastSyncedAt)} · Пар в кэше (14 дн.): ${lessonsCount}`
                  : `Пар в кэше: ${lessonsCount} · Подключите ключ в настройках`}
              </div>
            </div>
          </div>

          {hasCloudConfig && (
            <button
              type="button"
              onClick={onSyncNow}
              aria-label="Обновить сейчас"
              className="h-10 w-10 rounded-xl border border-[var(--border)] bg-[var(--bg)] flex items-center justify-center text-[var(--text-secondary)] active:scale-95"
            >
              <RefreshCw
                className={`w-4 h-4 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`}
              />
            </button>
          )}
        </div>

        {syncError && (
          <div className="rounded-xl bg-[var(--terra-soft)] px-3 py-2 text-[12.5px] text-[var(--terra)]">
            {syncError}
          </div>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          className="w-full h-11 rounded-xl border border-[var(--border)] bg-[var(--bg)] text-[13.5px] font-medium text-[var(--text)] flex items-center justify-center gap-2 active:bg-[var(--bg-subtle)]"
        >
          <Settings className="w-4 h-4 text-[var(--text-secondary)]" />
          Настройки: привычки, облако, расписание .ics и тема
        </button>
      </section>

      {/* 3. Agent Activity Log */}
      <section>
        <div className="flex items-center gap-1.5 mb-2.5 px-0.5">
          <Bot className="w-4 h-4 text-[var(--text-secondary)]" />
          <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Журнал действий Antigravity
          </h2>
        </div>

        <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] divide-y divide-[var(--border)]">
          {agentLogs.length === 0 ? (
            <div className="p-4 text-[13px] text-[var(--text-tertiary)]">
              Записей пока нет. Утренний (08:00) и вечерний (22:00) разборы будут отображаться здесь.
            </div>
          ) : (
            agentLogs.slice(0, 8).map((log) => (
              <div key={log.id} className="px-3.5 py-3">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[13.5px] font-medium text-[var(--text)]">
                    {log.summary}
                  </span>
                  <span className="text-[11px] tabular-nums text-[var(--text-tertiary)] shrink-0">
                    {formatTimeShort(log.timestamp)}
                  </span>
                </div>
                {log.details && (
                  <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                    {log.details}
                  </p>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
