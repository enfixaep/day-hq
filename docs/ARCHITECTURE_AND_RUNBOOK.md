# Day HQ («Штаб дня») — Архитектура v2, сборка, деплой и откат

## 1. Владельцы данных и контракты (v2)
- **Единый источник правды в облаке:** Google Apps Script (`backend/Code.gs`) под `LockService` + файл состояния в Google Drive.
- **Контракты и версии (`src/core/contracts.ts`):**
  - `STATE_SCHEMA_VERSION = 2` (совместимость с `v1`: пустой `habits: []` сохраняется, неизвестные поля не теряются).
  - `PROTOCOL_VERSION = 2` (`POST` для `pull`, `push`, `revision`, `health`, `smart.add`, `icloud.retryFailed`).
  - `IDB_SCHEMA_VERSION = 2` (`src/core/localRepo.ts`): атомарное сохранение состояния, журнала `pendingOps`, `restoredIds` и `conflicts` в IndexedDB + зеркало в `localStorage`.
- **Общие фикстуры (`shared/fixtures/dayhq-fixtures.json`):** единый набор эталонных сценариев ICS (`COUNT`, `EXDATE`, `RECURRENCE-ID`, `STATUS:CANCELLED`, `@dayhq.app`, `TZID`, 29 февраля) и NLP (`23:59`, `23:30`, `12:70`, `10:75`), проверяемый в TS (`src/lib/ics.ts`, `src/lib/nlp.ts`), GAS (`backend/Code.gs`) и Python CLI (`hq_cli.py`).

## 2. Точки входа (Entrypoints)
- **PWA (React/TypeScript/Vite):** `src/main.tsx` → `src/App.tsx` → `src/hooks/useHQStore.ts`, `src/hooks/useFocusTimer.ts`.
- **Google Apps Script (`backend/Code.gs`, плоский файл без Node API):**
  1. `doGet`
  2. `doPost`
  3. `morningCloudTriageTrigger`
  4. `eveningCloudWrapTrigger`
  5. `checkUpcomingSlotsTrigger`
  6. `eveningHabitsReminderTrigger`
  7. `flushIcloudPendingStandalone`
  8. `setupTelegramAndTriggers`
- **Внешний Python CLI (`hq_cli.py`):** хранится вне публичного Git, синхронизируется с облаком только через `POST` (`cloud-pull`, `cloud-push`, `cloud-smart-add`, `sync-gcal --cloud`).
- **Windows-лаунчер (`desktop/DayHQLauncher.cs` + `desktop/day-hq.ico`):** отдельный профиль `%LOCALAPPDATA%\DayHQ\Profile`, одноразовый bootstrap `#auth=` только при первом запуске или с флагом `--reauth` (без постоянного секрета в аргументах процесса), фолбэк в системный браузер без утечки ключа в URL.

## 3. Команды проверки и сборки
```powershell
# 1. Юнит- и регрессионные тесты (PWA + GAS + фикстуры + таймер)
npm.cmd test

# 2. Проверка плоского артефакта Google Apps Script (8 entrypoints, без Node API)
npm.cmd run verify:gas

# 3. Продакшен-сборка PWA
npm.cmd run build

# 4. Сборка Windows-лаунчера с иконкой (тестовый или релизный EXE)
& "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /win32icon:desktop\day-hq.ico /out:DayHQLauncher.exe /r:System.Windows.Forms.dll desktop\DayHQLauncher.cs
```

## 4. Порядок релиза (выполняется владельцем отдельно)
1. **Резервная копия:** сохранить текущую копию `Code.gs` из Apps Script, резервную копию состояния Drive и `hq_cli.py.bak`.
2. **Backend (GAS):** обновить `backend/Code.gs` в Apps Script, выполнить деплой новой версии Web App, проверить `action: "health"` и `action: "revision"`.
3. **Frontend (PWA):** смержить ветку `refactor/audit-architecture` в `main` — GitHub Actions автоматически выполнит `npm test`, `npm run verify:gas`, `npm run build` и опубликует GitHub Pages.
4. **External CLI:** применить `hq_cli.diff` (или заменить `hq_cli.py` из проверенной копии), сохранив `hq_cli.py.bak`.
5. **Windows EXE:** пересобрать `DayHQLauncher.exe` с `desktop/day-hq.ico` и заменить установленный файл; при необходимости перепривязки запустить один раз с флагом `--reauth`.

## 5. План отката (Rollback)
- **PWA:** откат коммита в `main` (или редеплой предыдущего тега). Данные клиента v2 обратно совместимы с v1 (`day_hq_state_v1` и `day_hq_dirty_v1` продолжают зеркалироваться).
- **GAS:** в Apps Script переключить Web App Deployment на предыдущую стабильную версию. Поля v2 (`minSupportedRevision`, `confirmedRequestIds`, `deadLetterByUid`) игнорируются старым кодом без поломки JSON.
- **CLI:** восстановить `hq_cli.py` из `hq_cli.py.bak`.
- **EXE:** вернуть предыдущий `DayHQLauncher.exe` (профиль `%LOCALAPPDATA%\DayHQ\Profile` не затрагивается).

## 6. Инструкции для следующих сессий (Gemini / Antigravity)
- Всегда проверяйте `shared/fixtures/dayhq-fixtures.json` при любых правках ICS или NLP, чтобы клиент, GAS и Python CLI оставались в 100% паритете.
- Не меняйте `backend/Code.gs` на модули ES/CommonJS: он должен оставаться плоским файлом и проходить `npm.cmd run verify:gas`.
- Не добавляйте сетевые вызовы и не пишите секреты в URL (включая GET-фолбэки и аргументы лаунчера).
