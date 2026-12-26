import React, { useState } from 'react';
import {
  ArrowUpRight,
  Bot,
  Brain,
  Cloud,
  CloudOff,
  Pencil,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
} from 'lucide-react';
import {
  AgentLogEntry,
  InboxItem,
  MemoryCategory,
  MemoryFact,
  SyncStatus,
  TaskTag,
} from '../types';

const MEMORY_CATEGORIES: Array<{ value: MemoryCategory; label: string }> = [
  { value: 'people', label: '👤 Люди' },
  { value: 'slang', label: '🗣 Сленг и термины' },
  { value: 'study', label: '🎓 Учёба и профиль' },
  { value: 'places', label: '📍 Места' },
  { value: 'habits', label: '⚡ Привычки и длительности' },
  { value: 'preferences', label: '⚙️ Предпочтения' },
];

const CAT_LABEL_MAP: Record<MemoryCategory, string> = {
  people: '👤 Люди',
  slang: '🗣 Сленг и термины',
  study: '🎓 Учёба и профиль',
  places: '📍 Места',
  habits: '⚡ Привычки и длительности',
  preferences: '⚙️ Предпочтения',
};

interface InboxSyncViewProps {
  inbox: InboxItem[];
  memory: MemoryFact[];
  agentLogs: AgentLogEntry[];
  syncStatus: SyncStatus;
  lastSyncedAt: string | null;
  syncError: string | null;
  hasCloudConfig: boolean;
  lessonsCount: number;
  onAddInbox: (text: string, tag?: TaskTag) => void;
  onPromoteToToday: (inboxId: string) => void;
  onRemoveInbox: (inboxId: string) => void;
  onSaveMemory: (payload: {
    id?: string;
    category: MemoryCategory;
    key: string;
    fact: string;
  }) => void;
  onDeleteMemory: (memoryId: string) => void;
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
  memory,
  agentLogs,
  syncStatus,
  lastSyncedAt,
  syncError,
  hasCloudConfig,
  lessonsCount,
  onAddInbox,
  onPromoteToToday,
  onRemoveInbox,
  onSaveMemory,
  onDeleteMemory,
  onSyncNow,
  onOpenSettings,
}) => {
  const [quickText, setQuickText] = useState('');

  // Memory editor state
  const [memFormOpen, setMemFormOpen] = useState(false);
  const [editMemId, setEditMemId] = useState<string | null>(null);
  const [memCat, setMemCat] = useState<MemoryCategory>('people');
  const [memKey, setMemKey] = useState('');
  const [memFact, setMemFact] = useState('');

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickText.trim()) return;
    onAddInbox(quickText.trim(), 'Учёба');
    setQuickText('');
  };

  const startNewMemory = () => {
    setEditMemId(null);
    setMemCat('people');
    setMemKey('');
    setMemFact('');
    setMemFormOpen(true);
  };

  const startEditMemory = (m: MemoryFact) => {
    setEditMemId(m.id);
    setMemCat(m.category || 'preferences');
    setMemKey(m.key);
    setMemFact(m.fact);
    setMemFormOpen(true);
  };

  const submitMemory = (e: React.FormEvent) => {
    e.preventDefault();
    if (!memKey.trim() || !memFact.trim()) return;
    onSaveMemory({
      id: editMemId || undefined,
      category: memCat,
      key: memKey,
      fact: memFact,
    });
    setMemFormOpen(false);
    setEditMemId(null);
    setMemKey('');
    setMemFact('');
  };

  return (
    <div className="space-y-6 pb-8">
      {/* 1. Unsorted Inbox */}
      <section>
        <div className="flex items-center justify-between mb-2.5 px-0.5">
          <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Идеи во входящих ({inbox.length})
          </h2>
          <span className="text-[11.5px] text-[var(--text-tertiary)]">
            1 тап → в свободное окно дня
          </span>
        </div>

        <form onSubmit={handleAdd} className="mb-3 flex gap-2">
          <input
            type="text"
            placeholder="Записать идею или заметку без привязки ко времени..."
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
          <div className="rounded-2xl border border-dashed border-[var(--border-strong)] px-4 py-6 text-center">
            <p className="text-[14px] text-[var(--text-secondary)]">Входящие чисты</p>
            <p className="text-[12px] text-[var(--text-tertiary)] mt-1">
              Все текущие задачи и встречи сразу распределяются по слотам и в iCloud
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
                    {item.source === 'shortcut' && <span>· Telegram / Shortcuts</span>}
                    {item.source === 'agent' && <span>· Облако</span>}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => onPromoteToToday(item.id)}
                    className="h-10 px-3 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] text-[12.5px] font-medium flex items-center gap-1 active:scale-95 transition-transform"
                  >
                    <span>В слот</span>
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

      {/* 2. Long-Term Personal Bot Memory Manager */}
      <section>
        <div className="flex items-center justify-between mb-2.5 px-0.5">
          <div className="flex items-center gap-1.5">
            <Brain className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              Долгая память бота ({memory.length}/250)
            </h2>
          </div>
          <button
            type="button"
            onClick={memFormOpen ? () => setMemFormOpen(false) : startNewMemory}
            className="h-8 px-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[12px] font-medium text-[var(--text)] flex items-center gap-1 active:scale-96"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{memFormOpen ? 'Закрыть' : 'Добавить факт'}</span>
          </button>
        </div>

        {memFormOpen && (
          <form
            onSubmit={submitMemory}
            className="mb-3 rounded-2xl border border-[var(--accent)]/40 bg-[var(--bg-elevated)] p-3.5 space-y-2.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-[12.5px] font-semibold text-[var(--text)]">
                {editMemId ? 'Редактировать факт в памяти' : 'Новый факт для Gemini и Telegram-бота'}
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {MEMORY_CATEGORIES.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  onClick={() => setMemCat(c.value)}
                  className={`px-2.5 py-1 rounded-lg text-[11.5px] font-medium transition-colors ${
                    memCat === c.value
                      ? 'bg-[var(--accent)] text-white'
                      : 'bg-[var(--bg)] border border-[var(--border)] text-[var(--text-secondary)]'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <input
              type="text"
              required
              placeholder="Имя, слово или тема (напр.: Арина / Рубежка / Зал)"
              value={memKey}
              onChange={(e) => setMemKey(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />

            <textarea
              rows={2}
              required
              placeholder="Что бот должен помнить (напр.: Мастер по стрижке, тег Личное, обычно 1 час)"
              value={memFact}
              onChange={(e) => setMemFact(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMemFormOpen(false)}
                className="h-9 px-3 rounded-xl text-[12.5px] text-[var(--text-secondary)]"
              >
                Отмена
              </button>
              <button
                type="submit"
                className="h-9 px-3.5 rounded-xl bg-[var(--text)] text-[var(--bg-elevated)] text-[12.5px] font-medium"
              >
                Сохранить в память
              </button>
            </div>
          </form>
        )}

        {memory.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border-strong)] px-4 py-6 text-center">
            <p className="text-[13.5px] text-[var(--text-secondary)]">
              Память пока пуста — добавьте факт кнопкой выше или скажите боту «Запомни: ...»
            </p>
          </div>
        ) : (
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] divide-y divide-[var(--border)]">
            {memory.map((m) => (
              <div
                key={m.id}
                className="px-3.5 py-2.5 flex items-start justify-between gap-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[13.5px] font-semibold text-[var(--text)]">
                      {m.key}
                    </span>
                    <span className="px-1.5 py-0.2 rounded-md bg-[var(--bg-subtle)] text-[10.5px] text-[var(--text-secondary)]">
                      {CAT_LABEL_MAP[m.category] || '⚙️ Память'}
                    </span>
                  </div>
                  <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5 leading-snug">
                    {m.fact}
                  </p>
                </div>

                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => startEditMemory(m)}
                    aria-label="Редактировать"
                    className="h-8 w-8 rounded-lg flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text)] active:bg-[var(--bg-subtle)]"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteMemory(m.id)}
                    aria-label="Удалить"
                    className="h-8 w-8 rounded-lg flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--terra)] active:bg-[var(--terra-soft)]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 3. Sync & Settings Status Card */}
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
                  ? 'Облако 24/7 подключено (iCloud + Telegram + ПК)'
                  : syncStatus === 'offline'
                  ? 'Офлайн — изменения сохранены локально'
                  : syncStatus === 'error'
                  ? 'Ошибка связи с облаком'
                  : 'Локальный режим (облако ещё не подключено)'}
              </div>
              <div className="text-[12px] text-[var(--text-tertiary)] tabular-nums">
                {hasCloudConfig
                  ? `Обновлено: ${formatTimeShort(lastSyncedAt)} · Уведомления: за 1 час · В календаре: ${lessonsCount}`
                  : `В календаре: ${lessonsCount} · Подключите ключ в настройках`}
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
          className="w-full h-11 rounded-xl border border-[var(--border)] bg-[var(--bg)] text-[13.5px] font-medium text-[var(--text)] flex items-center justify-center gap-2 hover:bg-[var(--bg-subtle)]/50 active:bg-[var(--bg-subtle)]"
        >
          <Settings className="w-4 h-4 text-[var(--text-secondary)]" />
          Настройки: привычки, облако, тест уведомлений и тема
        </button>
      </section>

      {/* 4. Agent Activity Log */}
      <section>
        <div className="flex items-center gap-1.5 mb-2.5 px-0.5">
          <Bot className="w-4 h-4 text-[var(--text-secondary)]" />
          <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Журнал облачного автопилота
          </h2>
        </div>

        <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-elevated)] divide-y divide-[var(--border)]">
          {agentLogs.length === 0 ? (
            <div className="p-4 text-[13px] text-[var(--text-tertiary)]">
              Записей пока нет. Мгновенные ИИ-разборы, утренние (06:00) и вечерние (22:00) сводки отображаются здесь.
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
