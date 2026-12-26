# MEMORY.md — Atlas

## Обзор

`@shliamb/dsh-telegram-bot` (короткое имя проекта — `dsh-telegram-bot`) — внешний бандл-плагин DeepSeek Harness для работы с агентом из Telegram. Публикуется в npm под scoped-именем, потому что `dsh-telegram-bot` занято другим пакетом. MVP: rich Markdown/HTML с fallback, выбор пространства и сессии, одно progress-сообщение, баланс (2 знака) и звук в меню, сжатие через preset-команду `/compact`, подтверждение стопа, `/admin` с логами и перезапуском Harness, подтверждения/вопросы кнопками, Web-страница настроек (токен + ID админа), ru/en по языку Telegram.

0.2.5: процент контекста должен считаться по `projectedTokens` (источник уточнён в 0.2.7), пустые сессии скрыты и переиспользуются, текущая помечена `✅`, дефолтный список команд для не-ru языков английский, локаль привязки синхронизируется на каждом update.

0.2.6: вопросы/approval забирает только активная в Telegram сессия (`prepend` + `activeSessionId`); остальные идут в Web, а через 15 с без ответа бот присылает текст «В Web ожидается ответ/подтверждение» с workspace/session. Активная сессия в Web карточку не показывает.

0.2.7: процент берётся из `sessionProjections.snapshot(..., ['contextPressure'])` (`projectedTokens ?? pressureTokens`), потому что `tokenMeter.contextPressure()` отдаёт только `pressureTokens`; 15-сек кэш удалён, `/start`/`/menu`/«Домой»/`/status` обновляют баланс и контекст. При нажатии «Сжать» карточка сразу становится «Ожидайте» без кнопок; после сжатия показывается новый процент. Удалён лишний clear клавиатуры вопроса.

0.2.8: локальный `InlineKeyboard` вместо импорта из grammY; после reload плагина browser-entry grammY не отдаёт `InlineKeyboard`, из-за чего меню/вопросы падали с `InlineKeyboard is not a constructor`. Сборщик строит стандартный `inline_keyboard`.

0.2.9: при открытии сессии бот сам отправляет последний ответ агента, если он ещё не доставлен в этот чат. Источник — `sessionQuery.readSurface` (чтение лога, 0 токенов), маркер — `seq` события в таблице `delivered` домена `telegram_bridge` (до 500 записей). Вопрос пользователя не повторяется, длинный ответ делится, live-отправка обновляет маркер, отправки сериализуются очередью. Кнопки нет.

0.2.10: DSH 0.2.3-alpha.4 переименовал сервис аккаунта в `deepseekAccount`; баланс снова читается (сначала `deepseekAccount`, fallback `accountController` для 0.2.2). При отсутствии обоих — лог `balance-unavailable`, в меню `—`. Проверено на DSH 0.2.3-alpha.4.

0.3.0: файлы в обе стороны. Входящие document/photo/audio/voice/video/video_note/animation и альбомы из Telegram загружаются в выбранную сессию через `fileUploads` (`uploadImageStream` для JPEG/PNG/WebP/GIF, иначе `uploadStream`; HEIC — как файл), промпт получает части `text` + `file(receiptId)`. Исходящие — событие `deliverables/presented` от инструмента `present`; после `turn/end` бот отправляет файлы через `sendDocument`. Маркер доставки — таблица `deliverables` (`seq`, `pendingSeq`, `pendingFiles`, до 500 записей); catch-up при открытии сессии читает `listEvents`/`readSession` и досылает только непереданные файлы последнего хода. События сессии обрабатываются последовательно, чтобы текст уходил раньше файлов. `present` подтверждён в стандартном пресете и активной Telegram-сессии; `standard` — пресет по умолчанию.

0.3.1: в npm-архив входит только английский `README.md` (русский `README.ru.md` остаётся в GitHub), чтобы npm-страница показывала английскую версию. Код не менялся.

## Модули

- [Плагин](src/SPEC.md) — точка входа, конфиг, lifecycle.
- [Telegram UI](src/telegram/SPEC.md) — polling, меню, progress, i18n.
- [Bridge](src/bridge/SPEC.md) — пространства/сессии/агент, события, сжатие, catch-up последнего ответа.
- [State](src/state/SPEC.md) — привязки чатов и маркеры доставки в storageDomain.
- [DSH facade](src/dsh/SPEC.md) — узкий слой над Host-сервисами (`sessionQuery.readSurface`).
- [Logging](src/logging/SPEC.md) — файловый лог ошибок, ротация, `/logs`.
- [UX contract](docs/telegram-ux/SPEC.md) — экраны и тексты.

- [Client settings](src/client/SPEC.md) — браузерная страница настроек: токен через credentials, ID админа в конфиге

## Логические цепочки (Scenarios)

### Установка и первый запуск

Пользователь ставит бандл в профиль `web`, открывает «Плагины → dsh-telegram-bot → Настроить» и вводит токен бота и свой Telegram ID. Токен уходит в credentials, ID — в конфиг.

**Шаги:** `pnpm build` (Плагин -> [SPEC](src/SPEC.md)) -> `dsh plugin add` -> рестарт `dsh web` -> настройки плагина (Client settings -> [SPEC](src/client/SPEC.md)) -> сохранение перезапускает polling -> бот шлёт админу «Harness на связи» -> `/start` показывает меню (Telegram UI -> [SPEC](src/telegram/SPEC.md)).

### Выбор рабочего пространства

Пользователь открывает список пространств и выбирает одно.

**Шаги:** `/start` или `/menu` -> «Пространства» (Telegram UI -> [SPEC](src/telegram/SPEC.md)) -> список из `workspaceRegistry` (Bridge -> [SPEC](src/bridge/SPEC.md)) -> привязка чата сохраняется (State -> [SPEC](src/state/SPEC.md)). Если сессий нет — создаётся при первом сообщении.

### Открытие сессии и последний ответ

Пользователь возвращается в сессию, в которой работал в Web, и хочет понять, на чём остановились.

**Шаги:** выбор сессии `s:` или авто-выбор единственной -> `activateSession` (State -> [SPEC](src/state/SPEC.md)) -> карточка «Открыто» (Telegram UI -> [SPEC](src/telegram/SPEC.md)) -> `sessionQuery.readSurface` (DSH facade -> [SPEC](src/dsh/SPEC.md)) -> последний `assistant/message` -> сравнение `seq` с маркером `delivered` (State -> [SPEC](src/state/SPEC.md)) -> если новый, `sendText` частями и обновление маркера; иначе тишина. Вопрос пользователя не повторяется, токены не тратятся. Live-отправка обновляет тот же маркер; `pendingPrompt` пропускает catch-up.

### Текст в Harness

Пользователь пишет текст; он становится сообщением агента в выбранной сессии.

**Шаги:** текст -> allowlist -> активная привязка -> `sessionController.prompt` с `requestId` (Bridge -> [SPEC](src/bridge/SPEC.md)) -> агент выполняет ход -> события хода приходят в подписку.

### Прогресс и финал

Пользователь видит, что бот не завис, но не видит bash-вывод.

**Шаги:** `turn/start` -> одно progress-сообщение `💭 думает` -> `tool/call` -> `🔧 bash: <короткая команда>` -> `✍️ пишет` -> финальный текст отдельным сообщением, разбитый по лимиту; progress становится `✅` (Telegram UI -> [SPEC](src/telegram/SPEC.md)).

### Завершение в другом пространстве

Работа закончилась в сессии, которая сейчас не открыта.

**Шаги:** `turn/end` (Bridge -> [SPEC](src/bridge/SPEC.md)) -> фильтр subagent -> одно уведомление `✅ Работа завершена` с кнопкой «Открыть» (Telegram UI -> [SPEC](src/telegram/SPEC.md)) -> кнопка меняет активную привязку (State -> [SPEC](src/state/SPEC.md)).

### Сжатие истории

Пользователь видит процент контекста и при необходимости сжимает историю.

**Шаги:** `/menu` -> «Сжать — N%» -> подтверждение -> «Сжать» -> карточка сразу меняется на «⏳ Сжимаю историю… Подождите» без кнопок -> `commands.execute(agent, '/compact')` (Bridge -> [SPEC](src/bridge/SPEC.md)) -> preset-scoped обработчик `command-compact` вызывает `compaction.compactNow` -> результат и новый процент из projection view (Telegram UI -> [SPEC](src/telegram/SPEC.md)). Если агент занят — понятный отказ.

### Язык интерфейса

Меню и статусы идут на языке Telegram.

**Шаги:** update -> `ctx.from.language_code` -> `ru*` → русский, иначе английский (Telegram UI -> [SPEC](src/telegram/SPEC.md), UX contract -> [SPEC](docs/telegram-ux/SPEC.md)). Стартовое приветствие — локаль из привязки админа или `ru`.

### Рестарт

После перезапуска Host бот снова на связи, привязки сохранены.

**Шаги:** загрузка плагина (Плагин -> [SPEC](src/SPEC.md)) -> `storageDomain` открывает `telegram_bridge` (State -> [SPEC](src/state/SPEC.md)) -> long polling -> активное пространство/сессия восстановлены.

### Перезапуск из Telegram

Пользователь далеко и хочет перезапустить Harness с телефона.

**Шаги:** `/admin` -> «Перезапустить Harness» -> подтверждение -> `restartHarness` (Плагин -> [SPEC](src/SPEC.md)) -> фоновый `pnpm dsh web --no-open`, лог `harness-restart.log` -> бот возвращается и шлёт «Harness на связи» (Telegram UI -> [SPEC](src/telegram/SPEC.md)). Web-страницу после рестарта нужно обновить.

### Диагностика ошибок

Ошибка бота или Telegram не теряется и не требует пересказа пользователем.

**Шаги:** ошибка -> `src/logging` пишет JSONL в `$DSH_HOME/logs/telegram-bot.log` и дублирует в `ctx.logger` (Logging -> [SPEC](src/logging/SPEC.md)) -> `/admin` -> «Логи» отдаёт хвост документом (Telegram UI -> [SPEC](src/telegram/SPEC.md)) -> агент может прочитать файл напрямую.

### Выбор сессии (ветки)

В пространстве может быть несколько сессий; бот показывает их список.

**Шаги:** выбрал пространство -> `sessionController.list` (Bridge -> [SPEC](src/bridge/SPEC.md)) -> если сессий несколько, inline-picker `🟢/⚪` (Telegram UI -> [SPEC](src/telegram/SPEC.md)) -> выбрал сессию -> `activeSessionId` сохранён (State -> [SPEC](src/state/SPEC.md)). Если сессия одна — выбирается автоматически; если ноль — создаётся при первом тексте. Текст до выбора ждёт в `pendingPrompt`.

### Баланс, звук и rich-меню

Пользователь открывает меню и видит баланс, контекст и цветные кнопки.

**Шаги:** `/start` -> `deepseekAccount.getBalance` (fallback `accountController` для 0.2.2) + `tokenMeter.contextPressure` (Bridge -> [SPEC](src/bridge/SPEC.md)) -> rich-сообщение с H1-балансом (2 знака) и кнопками (Telegram UI -> [SPEC](src/telegram/SPEC.md)). Кнопка звука меняет `ChatBinding.sound` (State -> [SPEC](src/state/SPEC.md)); при выключении ответы и progress идут с `disable_notification`.

### Подтверждение инструмента / вопрос агента

Агент просит подтверждение или задаёт варианты.

**Шаги:** `approval/request` или `user-questions/request` -> проверка привязки сессии (Bridge -> [SPEC](src/bridge/SPEC.md)) -> rich-сообщение с кнопками (Telegram UI -> [SPEC](src/telegram/SPEC.md)) -> ответ возвращает `allowed-once`/`rejected` или выбранный вариант; таймаут 10 минут. Вопросы идут по одному: single-select — кнопка, multi-select — toggle + «Готово», без options — текст. «Свой ответ»/текст при открытом вопросе уходит как `custom`, «Пропустить» — пустой `selected`; пока вопрос/approval открыт, текст не ставится в очередь. В Web уходит только вопрос без привязки/agent.

### Настройка из Web

Пользователь открывает «Плагины → dsh-telegram-bot → Настроить» и вводит токен и Telegram ID.

**Шаги:** `credentials.describe` (только статус) -> токен `credentials.set` -> `configForm.set('adminUserId')` (Client settings -> [SPEC](src/client/SPEC.md)) -> Host получает `credentials/reference-updated`/`settings/document-updated` -> `start()` перечитывает volatile-конфиг -> polling поднимается (Плагин -> [SPEC](src/SPEC.md)).

### Параллельные задачи в разных пространствах

Пользователь запускает задачу в одном пространстве, переключается в другое и запускает ещё одну.

**Шаги:** `prompt` -> `runtime.sessionChats.set(sessionId, chatId)` (Bridge -> [SPEC](src/bridge/SPEC.md)) -> переключение меняет только активную привязку -> события старой сессии всё равно находят чат через `sessionChats` -> свой progress по `sessionId` продолжает редактироваться, финал приходит отдельным сообщением (Telegram UI -> [SPEC](src/telegram/SPEC.md)). Последняя стадия не теряется: throttle откладывает её в `pendingText`.

### Маршрутизация вопросов (0.2.6)

Сессия открыта в Telegram (`activeSessionId`) → её `user-questions/request` и `approval/request` забирает бот и показывает кнопки; в Web карточки нет. Любая другая привязанная сессия → запрос остаётся в Web, а через 15 секунд без ответа в Telegram уходит текст «В Web ожидается ответ/подтверждение: пространство / сессия». Непривязанная сессия уведомляет админ-чат. Это уточняет прежнее «в Web уходит только вопрос без привязки/agent»: теперь в Web уходит всё, кроме активной Telegram-сессии.

## Roadmap

- [x] **Phase 0 — каркас.** Пакет и `cordis.patch.yml`, сборка, установка в `web`, `/start` и список пространств.
- [x] **Phase 0.1 — логи.** Файловый лог `$DSH_HOME/logs/telegram-bot.log`, ротация, `/logs`.
- [x] **Phase 1.1 — текст и progress.** Inline-выбор пространства, текст в сессию, одно редактируемое progress-сообщение, финальный текст, привязки в storageDomain.
- [x] **Phase 1.2 — сессии.** Выбор ветки/сессии в пространстве, `/new`, `pendingPrompt`, названия из `projections.title`.
- [x] **Phase 1.3 — rich UI и управление.** Rich Markdown/HTML с fallback, H1-баланс, цветные кнопки, звук on/off, сжатие с процентом, `/stop`, `/status`, предупреждение о низком балансе.
- [x] **Phase 2.1 — подтверждения и вопросы.** Approval/request и user-questions/request кнопками, таймаут 10 минут.
- [x] **Phase 2.3 — упрощение и админка.** В нижнем меню только `/start`; скрытые команды; стоп с подтверждением; `/admin` с логами и перезапуском; приветствие при старте; баланс до 2 знаков; сжатие через preset-команду `/compact`; исправлен `valueSchema` привязок.
- [x] **Phase 3.1 — страница настроек.** Клиентская вкладка «Настроить»: токен в credentials (write-only) и ID админа в volatile-конфиге; автоперезапуск polling по событиям.
- [x] **Phase 3.2a — документация и архив.** README.md на английском + README.ru.md, `LICENSE`, `.gitignore`, готовый `dist/shliamb-dsh-telegram-bot-0.2.4.tgz`; проверено отсутствие токена/ID в репозитории.
- [ ] **Phase 2.2 — остатки интерактива.** `/history`, reply-маршрутизация, уведомления о завершении в других сессиях.
- [x] **Phase 3.2b — npm.** Пакет `@shliamb/dsh-telegram-bot@0.2.4` опубликован в npm; профиль `web` переключён на registry-версию. Для загрузки registry-копии в текущий Host нужен рестарт.
- [ ] **Phase 3.2c — каталоги плагинов.** Добавить пакет в FindHarness/dsh.so (через npm `dsh-plugin` keyword или PR в awesome-dsh-plugin) и проверить установку/обновление через UI.

- [x] **Phase 3.3 — вопросы в Telegram.** Вопросы показываются по одному; single-select кнопками, multi-select toggle + «Готово», без options — текст; «Свой ответ»/текст уходят как `custom`, «Пропустить» — пустой `selected`; пока вопрос/approval открыт, текст не ставится в очередь; батчи вопросов сериализуются по чату.

- [x] **Phase 3.4 — 0.2.5.** Процент контекста по `projectedTokens` (совпадает с Web после сжатия); пустые сессии скрыты из picker и переиспользуются, текущая помечена `✅`; дефолтный английский список команд для не-ru языков; локаль привязки синхронизируется на каждом update.

- [x] **Phase 3.5 — 0.2.6.** Маршрутизация интерактива: `prepend` для questions/approval, активная в Telegram сессия забирает запросы, остальные остаются в Web; через 15 с без ответа — текст «В Web ожидается ответ/подтверждение: workspace / session» (непривязанная — в админ-чат); логи claimed/delegated.

- [x] **Phase 3.6 — документация 0.2.6.** README.md/README.ru.md: возможности, маршрутизация вопросов, автоматический ru/en, стек, скриншот меню, ограничения и roadmap; изображение в `images/telegram-menu-ru.jpg`.

- [x] **Phase 3.8 — 0.2.8.** Локальный `InlineKeyboard`; после reload плагина меню, вопросы и подтверждения снова работают; проверено вопросом с кнопкой «Да».

- [x] **Phase 3.7 — 0.2.7.** Контекст из projection snapshot вместо `tokenMeter.contextPressure`; убран 15-сек кэш; `/start` и меню принудительно обновляют баланс/контекст; при сжатии показывается «Ожидайте» без кнопок; удалён лишний clear клавиатуры вопроса.

- [x] **Phase 3.9 — 0.2.9.** Catch-up последнего ответа при открытии сессии: `sessionQuery.readSurface`, маркер `delivered` (`chatId:sessionId → seq`, до 500), без кнопки и без вопроса пользователя; live-отправка обновляет маркер. Собрано в `lib/` и `dist/`, опубликовано в npm и git, профиль `web` обновлён.

- [x] **Phase 3.10 — 0.2.10.** Совместимость с DSH 0.2.3-alpha.4: `deepseekAccount` вместо удалённого `accountController`; fallback для 0.2.2; лог `balance-unavailable`. Проверено на 0.2.3-alpha.4.

- [x] **Phase 3.11 — 0.3.0.** Файлы в обе стороны: входящие медиа Telegram через `fileUploads` (image/file, альбомы, HEIC как файл, лимит 20 МБ) и исходящие файлы `present` после `turn/end` (лимит 50 МБ, `sendDocument`, подпись). Durable-маркеры `deliverables` с частичной доставкой и catch-up последнего хода; `listEvents`/`readSession` для catch-up. События сессии сериализуются по `sessionId`.

## Ограничения (Rules)

- Только профиль `web`, только внешний бандл. Исходники DSH не менять.
- Node/TypeScript + grammY. `aiogram` не использовать: это Python.
- Никаких runtime-импортов `@deepseek-ai/dsh-*`; только type-only/локальные типы.
- Allowlist на message/callback, только private chat; админ — `adminUserId` из allowlist.
- Чувствительные данные не фильтровать (решение пользователя), но токен и содержимое сообщений не логировать.
- Без typing-индикатора: прогресс показывается редактированием одного сообщения.
- Финальный текст не стримить; отправлять целиком, делить по лимиту Telegram.
- Одно progress-сообщение на ход; только основные уведомления, без потока «готово» на каждый шаг.
- Rich-вывод: Markdown → rich HTML → plain text; таблицы, заголовки, списки, details — если поддерживает Bot API.
- Нижнее меню: только `/start`; `/admin` — chat-scope только для админа; остальные команды скрыты.
- Главное меню: H1 с балансом (2 знака), пространство/сессия/контекст, цветные rich-кнопки; «Стоп» с подтверждением.
- Звук — глобальный на чат (`ChatBinding.sound`), без мутов на отдельные пространства.
- Баланс: показывать в меню; после `turn/end` предупреждать, если USD ≤ `lowBalanceUsd` (не чаще 1 раза в 6 ч); везде 2 знака после запятой.
- Сжатие: только idle; вызывать preset-команду `/compact` через `commands`, не искать `compaction` в корне.
- Привязки: домен `telegram_bridge`, таблица `chats`, ключ `valueSchema` (не `schema`).
- Перезапуск из Telegram: только админ, только после подтверждения, фоновый re-exec; лог `harness-restart.log`.
- Приветствие «Harness на связи» — при свежем старте процесса (uptime < 180 с), не при HMR.
- Подтверждения и вопросы: кнопками в Telegram, таймаут 10 минут; single-select/multi-select/текст/пропуск поддерживаются в Telegram, в Web уходит только непривязанный вопрос.
- Пока вопрос или approval открыт, текст не уходит в `sessionController.prompt`: он становится `custom`-ответом либо бот просит нажать кнопку.
- Файлы (0.3.0): входящие медиа — через `fileUploads` (JPEG/PNG/WebP/GIF как image, остальное и HEIC — как file; лимит Telegram 20 МБ); исходящие — только по `deliverables/presented` после `turn/end`, `sendDocument`, подпись из description, лимит 50 МБ. Автоскан workspace не делать, Office/OCR/HEIC-конвертацию в боте не делать. Дедупликация по `seq`+индексу файла в таблице `deliverables`; catch-up — по последнему ходу с файлами. События сессии обрабатывать последовательно.
- Прокси/локальный Bot API Server для больших файлов пока не трогать.
- Host должен быть включён; один токен на запущенный Host (иначе 409).
- Язык интерфейса: `ru*` → русский, иначе английский.
- Логи: `$DSH_HOME/logs/telegram-bot.log`, JSONL, `0600`, 2 МБ × 3; токен редактируется.
- Логи — через `/admin` → «Логи»; доступно только админу.
- Не логировать текст сообщений; только id, метод и код ошибки.
- Web-страница настроек: токен + ID админа уже есть; порог баланса и «Скачать лог» — позже.
- Настройки: токен — только в credentials ref `DSH_TELEGRAM_BOT_TOKEN` (write-only remote); ID админа — volatile `adminUserId` в конфиге плагина.
- Клиентская страница: `dsh.client` + `exports["./client"]` + `lib/client.js`; без неё страница не появится, host-бот продолжит работать.
- `pnpm build` собирает host (`tsc`) и client (`tsdown`); `pnpm check` проверяет оба.
- Прогресс: один на `sessionId`; события старой сессии после переключения всё равно маршрутизируются через `sessionChats`; throttle не теряет последнюю стадию.
- Рестарт Harness: только через `pnpm dsh web --no-open`, не сырой `node ... bin.ts web` (иначе теряется pnpm-разрешение модулей).
- Публичный репозиторий: `.gitignore` исключает `node_modules`, логи, env и локальный state; `README.md` — английский, `README.ru.md` — русский, ссылки между версиями; `lib/` и `dist/*.tgz` закоммичены, чтобы установка не требовала пересборки.
- В репозитории и архиве не должно быть реального токена и Telegram ID; перед публикацией проверять `dist/*.tgz` и текстовые файлы.
- Открытие сессии: показывать только последний ответ агента (не вопрос пользователя); сравнивать `seq` с маркером `delivered`, а не с Telegram `message_id` — история чата боту недоступна. Long text дробить, пустой/tool-only ответ — тишина, `pendingPrompt` пропускает catch-up.
- Маркер доставки: таблица `delivered` в домене `telegram_bridge`, ключ `chatId:sessionId`, только `seq` и `at`, до 500 записей; live- и catch-up-отправки обновляют его после успешной отправки, очередь `(chatId, sessionId)` защищает от гонки.
- Deliverables: таблица `deliverables` (`chatId:sessionId`, `seq`, `pendingSeq?`, `pendingFiles?`, `at`, до 500); `deliverables/presented` — log-only событие, читать через `readSession`/`listEvents`, не через `readSurface`.
- Контекст: `projectedTokens ?? pressureTokens`; `pressureTokens` не видит сжатие. Кэш 15 с сбрасывать после сжатия и по `compaction/end`.
- Язык: `ru*` → ru, любой другой → en; дефолтный список команд — английский; локаль привязки обновляется на каждом update.
- Сессии: пустые черновики не показываются в picker и переиспользуются при «Новой сессии»; `✅` — текущая, `🟢` — работает, `⚪` — ожидает.
- Интерактив: listeners `user-questions/request`/`approval/request` — `prepend: true`; забирает только сессия, равная `ChatBinding.activeSessionId`. Остальные — `next()` в Web; через 15 с без ответа текст «В Web ожидается ответ/подтверждение» с workspace/session. Непривязанная сессия уведомляет админ-чат; уведомление не забирает запрос, уважает звук, для approval содержит имя инструмента.
- Активная в Telegram сессия не показывает вопрос/approval в Web — это осознанный приоритет; Web остаётся основным для всех остальных сессий.
- README-скриншоты: `images/telegram-menu-ru.jpg`; в README используется абсолютный raw GitHub URL, чтобы картинка работала и на GitHub, и в npm-README. Секреты/ID/полный sessionId на скриншотах не допускаются.

- Публикация в npm: токен в `~/.npmrc` обычно невалиден/истёк (`401 Unauthorized`/`404 Not Found` на publish). Не тратить время на ручной ремонт токена: запускать браузерную авторизацию (`npm login --auth-type=web`), пользователь подтверждает вход в браузере, затем публиковать `npm publish --access public`. После успешной публикации переключить профиль `web` с локального архива на registry-версию.

- README: основной — английский `README.md`; в npm-архив входит только он, поэтому страница npm всегда английская. `README.ru.md` остаётся в GitHub-репозитории и в npm-пакет не пакуется.

- Русский README переименован в `README_RU.md`: npm-пакер автоматически включает любые файлы `README.*` в архив, поэтому `README.ru.md` попадал в npm-пакет и становился README-страницей. В npm теперь входит только английский `README.md`; `README_RU.md` остаётся в GitHub.

## Стиль пользователя (User Style)

- Диалог: по-русски, коротко и просто, без лишней теории.
- UI: ru/en, короткие строки; эмодзи только как статус (💭 🔧 ✍️ ✅ ⚠️).
- Код: TypeScript strict, маленькие модули, минимум зависимостей.
- Без runtime-импортов DSH; локальные типы и фасад.
- Комментарии только там, где логика неочевидна.
- Сообщения в Telegram: rich Markdown/HTML с fallback; без bash-вывода, без стрима.
- Пользователь любит постепенные изменения, простые меню и минимум лишних кнопок.
