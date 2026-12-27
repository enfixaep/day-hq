# Штаб дня (Day HQ) — контекст для ревью (Claude Code)

Личный планировщик студента-архитектора (Караганда, UTC+5, `Asia/Qyzylorda`). Язык интерфейса и бота — русский. Цель: «как песочные часы» — стабильно, без ручной возни, быстро.

## Архитектура
```
iPhone PWA + Windows-лаунчер ──► Google Apps Script Web App (backend/Code.gs, ядро v11)
Telegram-бот (текст + голос) ──►   ├─ состояние: hq-state.json на Google Drive
                                   ├─ Gemini Flash: разбор текста/голоса, память бота
                                   ├─ iCloud CalDAV: PUT/DELETE событий (родной Календарь iPhone)
                                   └─ 4 time-триггера: 06:00 сводка, каждые 5 мин пуш за 1 ч,
                                      21:30 привычки, 22:00 перенос гибких задач
```
- Фронтенд: `src/` (React + TS + Vite + Tailwind + vite-plugin-pwa), хостинг GitHub Pages `https://enfixaep.github.io/day-hq/` (репозиторий **публичный**), деплой GitHub Actions на push в `main`.
- Бэкенд: `backend/Code.gs` — **санитизированная** копия (плейсхолдеры вместо ID). Рабочая копия с реальными ID: `backend/Code.local.gs` (в `.gitignore`, не коммитить).
- Windows-приложение: `desktop/DayHQLauncher.cs` → `%LOCALAPPDATA%\DayHQ\DayHQ.exe` (окно `msedge --app`, подхватывает ключ из `~/.gemini/config/day-hq-secrets.json` через `#auth=` фрагмент).
- Локальные утилиты: `~/.gemini/config/skills/day-hq/` (`SKILL.md`, `scripts/hq_cli.py`).

## Секреты (НЕ в репозитории, значения не искать в git)
`hq-server-config.json` на Google Drive: `secretKey`, `telegramBotToken`, `telegramChatId`, `webAppUrl`, `icloudEmail`, `icloudAppPassword`, `icloudCalendarUrl`, `geminiApiKey`, `geminiModels`. Локально: `~/.gemini/config/day-hq-secrets.json`, `day-hq-telegram.json`. В публичный репо секреты попадать не должны — проверь это первым делом.

## Модель данных (`src/types.ts`, HQState)
`inbox, tasks, deadlines, habits, habitLogs(+habitLogsUpdatedAt), customEvents, memory(≤250), deletedIds(≤300 надгробий), lessonsCache(iCloud .ics, только чтение), gcalEventsCache, agentLogs, revision`.
Разделение: `lessonsCache` = пары из университетского .ics; `customEvents` (source `manual`) = личные события; `tasks` = гибкие слоты.

## Синхронизация (самое рискованное место)
- Клиент `useHQStore.ts`: оптимистичный `mutate` → debounce 380 мс → `push` (с `inFlightRef` и повторной отправкой при ошибке); опрос `POST pull` раз в 15 с (повторяет `push`, если есть неотправленные правки); новый девайс с `revision<=2` сначала `pull`.
- Сервер `doPost('push')`: слияние по `id` (`mergeEntityArray`, сравнение `Date.parse`): побеждает больший `updatedAt/createdAt`, удалённое — по `deletedIds`; `restoredIds` для Undo; демо-записи `tsk-welcome-*/ddl-welcome-*` вырезаются при `revision>2`; `agentLogs` объединяются по `id`; дифф изменений `tasks`/`customEvents` ставится в `icloudPending` и отправляется в iCloud CalDAV **после снятия блокировки** (с ретраем в 5-минутном триггере).
- Бот и `smart.add` вызывают Gemini **до** захвата `LockService`, затем под блокировкой перечитывают состояние и применяют правки. iCloud-события: `uid = id записи` (`@dayhq.app` пропускаются при чтении `.ics`).
- `hq_cli.py`: `cloud-pull`, `cloud-push`, `sync-gcal --cloud` (через `action: 'gcal.sync'`) — прямая запись в `hq-state.json` через Drive API запрещена.

## Напоминания
`checkUpcomingSlotsTrigger` (каждые 5 мин): пуш за ~1 ч, окно 35..68 мин, дедуп через `PropertiesService` (`rem60_<date>_<id>_<start>`). Покрывает customEvents, tasks, пары .ics; после 22:50 смотрит на завтра. В iCloud VALARM: −60 и −15 мин.

## Что просим проверить (по приоритету)
1. **Утечки секретов** в git-истории и `backend/Code.gs`, `dist/`.
2. **Слияние на сервере**: гонки push vs Telegram-бот; удаление+редактирование с разных устройств; рост `deletedIds`; потеря `agentLogs`/`habits` при слиянии; поведение при `restoredIds`.
3. **Напоминания**: часовые пояса (`TZ_OFFSET_MINS`, `fmtISO/fmtHHMM`), переход через полночь, повторные отправки, события без `endTime`.
4. **iCloud CalDAV**: экранирование, `Basic auth`, коды 404/412, дубликаты при смене даты, удаление при `deleteTask/deferTask`.
5. **Gemini-разбор**: валидация JSON, `op=update/delete` с неверным `targetId`, защита от дублей (`titlesLookSame`), память (`applyMemoryUpdates`), деградация на regex-парсер `parseRussianItem`.
6. **Фронтенд**: типы, `useHQStore` (замыкания на `stateRef`), Undo, адаптив (<1024px iOS, ≥1024px сайдбар), хоткеи, `consumeUrlHashAuth`.
7. Cyrillic-регулярки: в JS нельзя `\b` рядом с кириллицей (использовать явные границы).

## Как запустить проверки
```powershell
cd C:\Users\enfix\.gemini\antigravity\scratch\day-hq
& "C:\Program Files\nodejs\npm.cmd" test        # vitest (7 тестов)
& "C:\Program Files\nodejs\npm.cmd" run build   # tsc -b && vite build
```
Живая проверка облака (нужен ключ из `day-hq-secrets.json`): `GET <webAppUrl>?action=health&key=...` → версия 11, 4 триггера, интеграции.

## Ограничения среды
- Деплой Apps Script — только вручную через редактор (в браузере): заменить `Код.gs`, «Управление развертываниями → Новая версия». `CalendarApp` в коде **не использовать** (требует повторной авторизации).
- Windows PowerShell 5.1: без `&&`; npm вызывать как `& "C:\Program Files\nodejs\npm.cmd"`. Пуши в GitHub — через `gh.cmd api` (Git Data API), не `git push`.
- Не менять пары (`lessonsCache`) — они только читаются из iCloud .ics.

## Локальные автоматизации Antigravity (сайдкар-агенты)
- `day-hq-morning` (`05:30`) и `day-hq-evening` (`21:30`): read-only синхронизация Google Календаря (`gcalendar readonly events` → `hq_cli.py sync-gcal --cloud`).
- `day-hq-gmail-triage` (`10:00` и `18:00`, `flash`): разбор важных писем Gmail → `hq_cli.py cloud-smart-add` + черновики ответов (`create-draft`, без автоотправки) + тихий Telegram-дайджест.
- `day-hq-arch-radar` (Сб `12:00`, `flash`): поиск открытых студенческих/международных арх-конкурсов и грантов → отчёт + дайджест в Telegram.
- `day-hq-weekly-review` (Вс `20:00`, `pro`): выгрузка `cloud-pull` → `weekly-stats` → аналитический отчёт за 7 дней и прогноз на следующую неделю в Telegram.
- Отчёты и реестры дедупликации: `~/.gemini/config/day-hq-automations/` (`reports/`, `gmail-seen.json`, `competitions-seen.json`).
</Parameter>
</invoke>
