import React, { useState } from 'react';
import { AlertCircle, ChevronDown, ChevronUp, Download, RefreshCw, X } from 'lucide-react';
import { SyncConflict } from '../core/contracts';
import { DataHealthDisplay } from '../lib/viewHelpers';

interface DataStatusPanelProps {
  health: DataHealthDisplay;
  hasCloudConfig: boolean;
  storageError: string | null;
  syncError: string | null;
  pendingOpsCount: number;
  deadLetterCount: number;
  memoryCount: number;
  lastSyncedAt: string | null;
  conflicts: SyncConflict[];
  onClose: () => void;
  onSyncNow: () => void;
  onRetryStorageSave: () => void;
  onRetryIcloudFailed: () => void;
  onResolveConflict: (conflictId: string, choice: 'local' | 'remote') => void;
  onExportJson: () => void;
  onOpenCloudSettings: () => void;
}

function formatConflictField(field?: string): string {
  if (field === 'icsUrl') return 'Основной календарь';
  if (field === 'extraIcsUrl') return 'Дополнительный календарь';
  return field || '';
}

function formatConflictValue(v: unknown, cf?: SyncConflict): string {
  if (
    cf?.entityType === 'settings' ||
    cf?.field === 'icsUrl' ||
    cf?.field === 'extraIcsUrl'
  ) {
    if (v === '' || v === null || v === undefined) return 'Пусто (удалён)';
    if (typeof v === 'string') {
      try {
        const u = new URL(v);
        return `Календарь (${u.hostname})`;
      } catch {
        return 'Адрес календаря (скрыт)';
      }
    }
    return 'Адрес календаря (скрыт)';
  }
  if (v === null || v === undefined) return '—';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.title === 'string') {
      const range =
        typeof o.startTime === 'string' && typeof o.endTime === 'string'
          ? ` (${o.startTime}–${o.endTime})`
          : '';
      return `${o.title}${range}`;
    }
    try {
      return JSON.stringify(v).slice(0, 140);
    } catch {
      return '[объект]';
    }
  }
  return String(v);
}

export const DataStatusPanel: React.FC<DataStatusPanelProps> = ({
  health,
  hasCloudConfig,
  storageError,
  syncError,
  pendingOpsCount,
  deadLetterCount,
  memoryCount,
  lastSyncedAt,
  conflicts,
  onClose,
  onSyncNow,
  onRetryStorageSave,
  onRetryIcloudFailed,
  onResolveConflict,
  onExportJson,
  onOpenCloudSettings,
}) => {
  const [techOpen, setTechOpen] = useState(false);

  const syncedLabel = lastSyncedAt
    ? (() => {
        try {
          return new Date(lastSyncedAt).toLocaleTimeString('ru-RU', {
            hour: '2-digit',
            minute: '2-digit',
          });
        } catch {
          return lastSyncedAt.slice(11, 16);
        }
      })()
    : '—';

  return (
    <div className="flex flex-col gap-5 h-full">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
        <h2 className="text-[18px] font-semibold text-[var(--text)]">Состояние данных</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Закрыть состояние данных"
          className="min-h-[40px] min-w-[40px] -mr-2 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] transition-colors"
        >
          <X className="w-4 h-4" strokeWidth={1.75} />
        </button>
      </div>

      {storageError && (
        <div
          role="alert"
          className="rounded-[12px] bg-[var(--terra-soft)] p-3.5 space-y-2.5"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-[var(--terra)] shrink-0 mt-0.5" strokeWidth={1.75} />
            <div className="min-w-0">
              <div className="text-[14px] font-semibold text-[var(--text)]">
                Не удалось сохранить на устройство
              </div>
              <div className="text-[13px] text-[var(--text-secondary)] mt-0.5 break-words">
                {storageError}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onRetryStorageSave}
              className="min-h-[40px] px-3.5 rounded-[10px] bg-[var(--primary-bg)] text-[var(--primary-fg)] text-[13.5px] font-medium"
            >
              Повторить
            </button>
            <button
              type="button"
              onClick={onExportJson}
              className="min-h-[40px] px-3.5 rounded-[10px] bg-[var(--bg-elevated)] text-[var(--text)] border border-[var(--border-strong)] text-[13.5px] font-medium"
            >
              Экспорт JSON
            </button>
          </div>
        </div>
      )}

      {conflicts.length > 0 && (
        <div className="space-y-2.5">
          <div className="text-[14px] font-semibold text-[var(--text)]">
            Конфликты версий ({conflicts.length})
          </div>
          {conflicts.map((cf) => (
            <div
              key={cf.id}
              className="rounded-[12px] bg-[var(--bg)] border border-[var(--border-strong)] p-3 space-y-2.5"
            >
              <div className="text-[14px] font-medium text-[var(--text)]">
                {cf.entityTitle || cf.entityId}
                {cf.field ? ` · ${formatConflictField(cf.field)}` : ''}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="rounded-[10px] bg-[var(--bg-elevated)] border border-[var(--border)] p-2.5">
                  <div className="text-[12px] text-[var(--text-secondary)]">Это устройство</div>
                  <div className="text-[13.5px] font-medium text-[var(--text)] mt-0.5 break-words">
                    {formatConflictValue(cf.localValue, cf)}
                  </div>
                </div>
                <div className="rounded-[10px] bg-[var(--bg-elevated)] border border-[var(--border)] p-2.5">
                  <div className="text-[12px] text-[var(--text-secondary)]">Облако</div>
                  <div className="text-[13.5px] font-medium text-[var(--text)] mt-0.5 break-words">
                    {formatConflictValue(cf.remoteValue, cf)}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onResolveConflict(cf.id, 'local')}
                  className="min-h-[40px] flex-1 px-3 rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] text-[13.5px] font-medium"
                >
                  Оставить локальную
                </button>
                <button
                  type="button"
                  onClick={() => onResolveConflict(cf.id, 'remote')}
                  className="min-h-[40px] flex-1 px-3 rounded-[10px] bg-[var(--bg-subtle)] text-[var(--text)] text-[13.5px] font-medium"
                >
                  Принять облачную
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="divide-y divide-[var(--border)] text-[14px]">
        <div className="flex items-center justify-between py-2.5">
          <span className="text-[var(--text-secondary)]">Общий статус</span>
          <span className="font-medium text-[var(--text)]">{health.label}</span>
        </div>
        <div className="flex items-center justify-between py-2.5">
          <span className="text-[var(--text-secondary)]">Устройство</span>
          <span
            className={`font-medium ${
              storageError ? 'text-[var(--terra)]' : 'text-[var(--ok)]'
            }`}
          >
            {storageError ? 'Ошибка' : 'Сохранено'}
          </span>
        </div>
        <div className="flex items-center justify-between py-2.5">
          <span className="text-[var(--text-secondary)]">Подключение облака</span>
          <span className="font-medium text-[var(--text)]">
            {hasCloudConfig ? 'Подключено' : 'Не подключено'}
          </span>
        </div>
        <div className="flex items-center justify-between py-2.5">
          <span className="text-[var(--text-secondary)]">Очередь отправки</span>
          <span className="tabular-nums font-medium text-[var(--text)]">{pendingOpsCount}</span>
        </div>
        <div className="flex items-center justify-between py-2.5">
          <span className="text-[var(--text-secondary)]">Ошибки iCloud</span>
          <span
            className={`tabular-nums font-medium ${
              deadLetterCount > 0 ? 'text-[var(--terra)]' : 'text-[var(--text)]'
            }`}
          >
            {deadLetterCount}
          </span>
        </div>
        <div className="flex items-center justify-between py-2.5">
          <span className="text-[var(--text-secondary)]">Последняя синхронизация</span>
          <span className="tabular-nums font-medium text-[var(--text)]">{syncedLabel}</span>
        </div>
      </div>

      {syncError && (
        <p className="text-[13px] text-[var(--terra)] break-words">{syncError}</p>
      )}

      <div className="space-y-2">
        {hasCloudConfig ? (
          <button
            type="button"
            onClick={onSyncNow}
            className="w-full min-h-[44px] px-4 rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] text-[14.5px] font-medium inline-flex items-center justify-center gap-2"
          >
            <RefreshCw className="w-4 h-4" strokeWidth={1.75} />
            Синхронизировать сейчас
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenCloudSettings}
            className="w-full min-h-[44px] px-4 rounded-[10px] bg-[var(--accent)] text-[var(--accent-ink)] text-[14.5px] font-medium"
          >
            Подключить облако
          </button>
        )}
        {deadLetterCount > 0 && hasCloudConfig && (
          <button
            type="button"
            onClick={onRetryIcloudFailed}
            className="w-full min-h-[44px] px-4 rounded-[10px] bg-[var(--terra-soft)] text-[var(--terra)] text-[14px] font-medium"
          >
            Повторить отправку в iCloud
          </button>
        )}
        <button
          type="button"
          onClick={onExportJson}
          className="w-full min-h-[44px] px-4 rounded-[10px] bg-[var(--bg-subtle)] text-[var(--text)] text-[14px] font-medium inline-flex items-center justify-center gap-2"
        >
          <Download className="w-4 h-4" strokeWidth={1.75} />
          Экспорт резервной копии JSON
        </button>
      </div>

      <div className="pt-2 border-t border-[var(--border)] mt-auto">
        <button
          type="button"
          onClick={() => setTechOpen((v) => !v)}
          className="w-full min-h-[36px] flex items-center justify-between text-[13px] text-[var(--text-secondary)] hover:text-[var(--text)]"
        >
          <span>Технические сведения</span>
          {techOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>
        {techOpen && (
          <div className="mt-2 space-y-1 text-[13px] text-[var(--text-secondary)] tabular-nums">
            <div>Память бота: {memoryCount} из 250</div>
            <div>Конфликтов открыто: {conflicts.length}</div>
            <div>Ожидающих операций: {pendingOpsCount}</div>
          </div>
        )}
      </div>
    </div>
  );
};
