# Day HQ («Штаб дня») — Правила разработки и UI

## 1. Предрелизный аудит сбоев и гонок (уроки ревью)
Перед любым деплоем проверяй не только идеальный сценарий, но и аварийные ветки:
- **Сетевые сбои и блокировки:** сбой `.ics` не должен ломать `pull`, `push` и триггеры; занятый `LockService` возвращает JSON `{ ok: false, retry: true }`, а в Telegram шлёт уведомление о повторе.
- **Сравнение времени:** всегда сравнивать `Date.parse(a) >= Date.parse(b)` (числа), никогда лексикографически (строки `+05:00` vs `Z`).
- **Синхронизация и Undo:** `Undo` — точечное обратное действие с новым `updatedAt` и `restoredIds`, без отката чужих правок; формы редактирования не должны сбрасываться при фоновом 15-секундном опросе (`useEffect` по `id`, не по ссылке на объект).
- **iOS Home Screen PWA (Safari / Chrome):** иконка на экране «Домой» имеет изолированное хранилище WebKit и не наследует `#auth=` из вкладки браузера. Всегда сохранять 1-тап подключение внутри standalone-режима, вызывать `navigator.storage.persist()` и запускать автосинхронизацию по `pageshow` + `focus` + `visibilitychange` с дедупликацией.
- **Живое время в UI:** расчёты вроде `computeFreeWindowsForDay` и линии «Сейчас» обязаны зависеть от `nowMins`, обновляемого по таймеру и при возврате на экран (`visibilitychange`/`pageshow`/`focus`), чтобы прошедшие окна исчезали сразу.
- **Telegram Markdown:** непарные `_`, `*`, `` ` `` в пользовательских названиях должны иметь автоматический фолбэк в plain text.
- **Автотесты:** всегда прогонять `npm.cmd test` и `npm.cmd run build` (в Windows PowerShell `npm.ps1` отключён) перед публикацией; не хардкодить «вчерашние» даты в тестах расписания.

## 2. Стандарт архитектурного UI (`unslop` + `ui-ux-pro-max`)
- **Палитра:** тёплая бумага `#F7F6F3` / графит `#121212`, акцент стальной синий `#3B6488` и терракота `#B65D43`. Никаких фиолетовых градиентов, свечений (`glow`) и цветных теней.
- **Типографика:** системный шрифт (SF Pro / Segoe UI) + `tabular-nums` / `.font-mono-num` для времени и счётчиков. Заголовки секций строго в **Sentence case** (без `uppercase tracking-wider`).
- **Иконки:** только Lucide (`w-4 h-4`, `strokeWidth={1.75}`). Никаких эмодзи вместо иконок и никаких декоративных `Sparkles`.
- **Сетка и тач-цели:** строго шкала `4px` (`gap-2`/`gap-3`, `p-4`); кликабельные элементы на мобильном `>= 44×44 px` (`h-11`).
- **Анимации и доступность:** только явные `transition-colors` / `transition-transform` (без `transition-all` и без `animate-pulse` на статичном хроме); обязательны `:focus-visible` и `@media (prefers-reduced-motion: reduce)`.

## 3. Инварианты данных и безопасности
- **Никогда** не публиковать и не коммитить `*.local.*`, `backend/Code.local.gs`, `backend/hq-state.json`, токены, ключи, `icsUrl` и Drive File ID.
- **Никогда** не использовать `CalendarApp` в `backend/Code.gs` и `\b` рядом с кириллицей в JS/TS.
- **Никогда** не перезаписывать `hq-state.json` напрямую через `gdrive mutate update` — все изменения только через сервер (`hq_cli.py cloud-pull` / `cloud-push` / `sync-gcal --cloud`).
- **Контракты и схемы v2:** единые типы, валидаторы и версии (`STATE_SCHEMA_VERSION=2`, `PROTOCOL_VERSION=2`, `IDB_SCHEMA_VERSION=2`) лежат в `src/core/contracts.ts`, правила слияния — в `src/core/merge.ts`, транзакционное хранилище IndexedDB + журнал операций (`pendingOps`) + персистентные `restoredIds` — в `src/core/localRepo.ts`, общие тестовые фикстуры ICS/NLP — в `shared/fixtures/dayhq-fixtures.json`.
- **Безопасный транспорт:** клиент и CLI отправляют `pull`, `push`, `revision`, `health`, `smart.add` только через `POST` с ключом в теле запроса (без секрета в URL).
- **CalDAV и ревизии:** `backend/Code.gs` хранит очередь `icloudPending` с `opId`, per-UID лизингом `icloudInFlight` и реконсиляцией просроченных лизов (A2), классификацией ошибок HTTP (401/403/429/5xx), экспоненциальным backoff (`nextRetryAt`) и персистентным `icloudDeadLetter` + `icloud.retryFailed` (A3), дедуплицирует `opIds` ДО `restoredIds` и требует `baseRevision >= minSupportedRevision` после прунинга tombstones (A4), хранит `processedTelegramUpdateIds` в Drive и защищает старые кнопки `hab:<id>` без даты (B3), сохраняет неизвестные поля сервера (`futureField`) и единый `buildId`/`version` (B4).
- **Межвкладочная целостность и синхронизация:** `useHQStore.ts` + `localRepo.ts` выполняют атомарный read-merge-write перед каждой мутацией + `BroadcastChannel`/`storage`-синхронизацию между вкладками (A1), строго обрабатывают `confirmedOpIds` (пустой/чужой/частичный массив не сбрасывает неподтверждённые операции, B1) и ограничивают автоповторы `STALE_REVISION` экспоненциальным backoff с лимитом 2 циклов (B2).
- **Паритет планировщика и ICS (TS / GAS / Python CLI):** единые границы дня `08:30–22:30` с проверкой `end <= 22:30` перед поздними событиями (C1), `DAILY+BYDAY` до `COUNT`, точное сравнение `UNTIL`, `MONTHLY`, отказ от фолбэка неизвестных `FREQ` (C2), IANA TZID с пересчётом DST на каждое повторение в `Asia/Qyzylorda` (C3), разбиение ночных интервалов (`23:30–24:00` + `00:00–01:00`) без потери 1 минуты и без дублирования напоминаний (`isContinuation`, C4).
- **Проверки перед релизом:** всегда прогонять `npm.cmd test`, `npm.cmd run verify:gas` и `npm.cmd run build`. Подробная архитектура, порядок деплоя и отката описаны в `docs/ARCHITECTURE_AND_RUNBOOK.md`.
