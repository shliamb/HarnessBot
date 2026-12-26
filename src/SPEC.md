# SPEC: src

## Суть работы

Точка входа Cordis-плагина `@shliamb/dsh-telegram-bot`: читает конфиг, проверяет обязательные поля, поднимает Telegram-бота и связывает его с DSH-сервисами. Плагин устанавливается в профиль `web` как внешний бандл и не меняет исходники DSH. Публикуется в npm под scoped-именем, потому что короткое `dsh-telegram-bot` занято другим пакетом.

## Входные данные

- `config` (schemastery `Config`): `adminUserId?` (volatile), `allowedUserIds?` (default `[]`), `botTokenRef?` (default `DSH_TELEGRAM_BOT_TOKEN`), `botToken?` (secret), `apiRoot?`, `lowBalanceUsd?` (default 1), `rich?` (default true).
- `ctx`: профиль `web` с обязательными `workspaceRegistry`, `sessionController`, `credentials`, `commands`; опциональными `deepseekAccount` (баланс, DSH 0.2.3+) или `accountController` (fallback для 0.2.2), `tokenMeter` (fallback процента), `sessionProjections` (актуальный процент контекста), `sessionQuery` (последний ответ при открытии сессии), `storageDomain` (привязки), `settings`.
- `adminUserId` приходит как `Volatile`-ссылка; при старте и после `settings/document-updated` значение перечитывается.
- Токен читается из credentials по `botTokenRef` (или `config.botToken` для headless); если токена нет — плагин живёт без polling.
- `compaction` не инжектится: сжатие идёт через команду `/compact` сервиса `commands`.
- События: `session/event`, `approval/request`, `user-questions/request`, `credentials/reference-updated`, `settings/document-updated`, lifecycle плагина.
- `ctx.logger` — зеркало файлового лога.

## Выходные данные

- Запущенный/остановленный grammY polling; при отсутствии токена polling не стартует.
- Записи в `ctx.logger` и `$DSH_HOME/logs/telegram-bot.log` без токена и содержимого сообщений.
- Disposer, который останавливает бота и таймеры.
- Rich-меню с H1-балансом (два знака после запятой), пространством, сессией, контекстом и цветными кнопками.
- Одно редактируемое progress-сообщение, финальный rich-текст частями по 3800 символов.
- Админ-экран: лог документом и перезапуск Harness с подтверждением.
- Приветствие «Harness на связи» админу при свежем старте процесса.
- Клиентская страница `lib/client.js`: форма токена и ID админа в `plugins.bundle.config` и `plugins.row.config`, кнопка «Настроить» в `plugins.detail.actions`.
- `lib/index.js` экспортирует `Config` для settings-формы.

- Отдельные сообщения вопросов агента: варианты кнопками, «Свой ответ», «Пропустить»; результат редактируется на месте.

- Rich-меню с H1-балансом (два знака после запятой), пространством, сессией, контекстом и цветными кнопками.
- Одно редактируемое progress-сообщение, финальный rich-текст частями по 3800 символов.
- Процент контекста из `projectedTokens ?? pressureTokens`; список сессий без пустых черновиков, текущая сессия помечена `✅`.

- Вопросы/approval активной Telegram-сессии идут в Telegram; остальные — в Web с текстовым уведомлением через 15 с.

## Логика (Вариации)

1. Валидировать конфиг: allowlist может быть пустым, админ опционален (до настройки).
2. Разрешить токен через `credentials.resolve(botTokenRef)`; при HMR-гонке credentials повторять до 3 с, затем лог `token-missing`; плагин остаётся загруженным без polling.
3. Вычислить админа: `config.adminUserId` (volatile) или первый `allowedUserIds`; админ всегда добавляется в allowlist.
4. Открыть `BindingStore` в домене `telegram_bridge`; при ошибке — memory-only.
5. Создать `BotRuntime`, подписаться на `session/event`, `approval/request`, `user-questions/request`.
6. Установить команды: дефолтный список — английский `/start` (fallback для любого не-ru языка), отдельные ru/en списки; `/admin` — chat-scope только для админа (дефолтный, ru, en).
7. Язык каждого ответа — `ru*` → ru, иначе en. На каждом разрешённом update локаль привязки синхронизируется с языком Telegram, чтобы события хода использовали актуальный язык.
8. На свежем старте процесса (uptime < 180 с) отправить админу rich-приветствие; при HMR не дублировать.
9. `/start` и `/menu` — один rich-экран; текст уходит в `sessionController.prompt` с `requestId`.
10. Сессии: пустые (`blank`) черновики скрыты из picker; «Новая сессия» переиспользует существующий черновик через `create({ workspaceId, sessionId })`; текущая помечается `✅`.
11. Сжатие: idle-проверка → `commands.execute(agent, '/compact')`; процент читается из `sessionProjections.snapshot(..., ['contextPressure'])` (`projectedTokens ?? pressureTokens`) и показывается после сжатия. Кэша нет; `/start`, `/menu`, «Домой» и `/status` всегда читают актуальное значение. При нажатии «Сжать» карточка сразу заменяется на «Ожидайте» без кнопок.
12. Баланс: `deepseekAccount.getBalance` (DSH 0.2.3+), fallback `accountController.getBalance` (0.2.2); кэш 60 с, два знака после запятой. Если нет ни одного сервиса — лог `balance-unavailable`, баланс `—`.
13. Стоп: подтверждение в rich-меню, затем `agent.cancel({ kind: 'user' })`.
14. `/admin`: лог документом; перезапуск Harness после подтверждения — фоновый re-exec через `pnpm dsh web --no-open` (не сырой Node, иначе pnpm-разрешение модулей теряется).
15. Runtime перезапускается по `credentials/reference-updated` (токен) и `settings/document-updated` (ID админа); `start()` перечитывает volatile-конфиг.
16. Клиентская страница сохраняет токен в credentials через write-only remote и ID админа в config form; после этого host перезапускает polling.
17. При HMR/reload — остановить старый runtime, поднять новый; привязки сохраняются.
18. Звук: `ChatBinding.sound`; при выключенном — `disable_notification: true` для ответов, progress и приветствия.
19. `user-questions/request` для привязанной сессии показывает вопросы в Telegram по одному: single-select — кнопки, multi-select — toggle + «Готово», без options — только текст; «Свой ответ» и текст при открытом вопросе уходят как `custom`, «Пропустить» — пустой `selected`. Пока вопрос/approval открыт, текст не ставится в очередь как новый prompt. Неподдерживаемый/непривязанный вопрос уходит в Web через `next()`.

20. Интерактив: `user-questions/request` и `approval/request` слушаются с `prepend: true`, чтобы Web-answerer не забирал запрос активной Telegram-сессии. Забираем только при совпадении `binding.activeSessionId`; иначе `next()` в Web и через 15 с текстовое уведомление в Telegram, если Web не ответил. Для непривязанной сессии уведомление идёт в админ-чат; при отсутствии админа — никуда.

21. Открытие сессии: после карточки «Открыто» бот читает последний `assistant/message` через `sessionQuery.readSurface` и отправляет его, если `seq` больше маркера доставки `(chatId, sessionId)`; live-отправка обновляет тот же маркер. Вопрос пользователя не повторяется, токены не тратятся, при `pendingPrompt` catch-up пропускается.

22. Файлы (0.3.0): `fileUploads` опционален; входящие медиа принимаются через `fileUploads`, а исходящие — по событию `deliverables/presented` после `turn/end`. События сессии обрабатываются последовательно в пределах сессии, чтобы финальный текст всегда уходил раньше файлов. Маркеры доставки файлов хранятся в `BindingStore` и переживают рестарт; `apiRoot` используется для скачивания файлов Telegram.

## Обработка ошибок

- Нет токена → лог `token-missing`, polling не стартует; после сохранения токена в настройках плагин перезапускается автоматически.
- Невалидный `adminUserId`/`allowedUserIds` → плагин не загружается, понятный лог.
- 401 неверный токен → лог, остановка polling.
- 409 конфликт polling → backoff, лог.
- Недоступен обязательный сервис → плагин не загружается.
- `storageDomain`/схема записи недоступны → memory-only, лог `state-open-failed`; HMR-гонка домена ретраится.
- Rich send/edit failure → rich HTML fallback → plain text; меню → classic inline keyboard.
- `accountController`/`deepseekAccount` отсутствует/ошибка → баланс `—`, лог `balance-unavailable`/`balance-failed`.
- `/compact` недоступен (`commands` нет, команда не найдена) → понятный отказ; ошибки команды → локализованный текст.
- Approval timeout 10 мин → `unavailable`; abort → `cancelled`; текст при открытом approval не ставится в очередь.
- Question timeout/abort → пустой `selected`; для нескольких вопросов остаток пропускается; `Next`/`Done` с пустым multi-select не отправляется.
- Вопрос без agent/чата не показывается в Telegram и уходит в Web через `next()`; ошибка отправки первого вопроса тоже отдаёт запрос в Web.
- Низкий баланс: предупреждение не чаще 1 раза в 6 часов; сбрасывается при балансе выше порога.
- Перезапуск: при ошибке spawn — лог `restart-failed` и сообщение в Telegram, процесс не завершается; ошибки дочернего процесса — в `$DSH_HOME/logs/harness-restart.log`.
- После рестарта браузерная сессия может потребовать обновления страницы; cookie подписана долговременным секретом, но launch URL нового процесса другой.
- Клиентская страница: `credentials.describe`/`set` refuse → «Не удалось сохранить»; `configForms` unavailable → поля disabled; клиентский бандл не загружен → страница не появляется, host-бот работает.
- Новый бандл/клиентская страница требуют рестарта Host; HMR не всегда подхватывает новый клиентский entry.

- 0.2.6: вопрос/approval активной Telegram-сессии забирает бот; для неактивной — Web и текст через 15 с; без agent/чата — Web без уведомления, если админ не задан.
- 0.2.7: процент контекста из projection snapshot (`projectedTokens`), без 15-сек кэша; `/start` обновляет баланс и контекст; при сжатии показывается «Ожидайте», кнопки убираются; удалён лишний clear клавиатуры вопроса.
- 0.2.8: локальный `InlineKeyboard` вместо именованного импорта из grammY. Browser-entry grammY не экспортирует `InlineKeyboard`, и после reload плагина все меню/вопросы падали с `InlineKeyboard is not a constructor`; сборщик клавиатур сериализуется в тот же `inline_keyboard`.
- 0.2.9: при открытии сессии бот автоматически присылает последний ответ агента (только assistant-текст, без вопроса пользователя), если он ещё не доставлен в этот чат. Источник — `sessionQuery.readSurface` (токенов не тратит), маркер — `seq` события в таблице `delivered` домена `telegram_bridge` (до 500 записей). Длинный текст делится, live-отправка обновляет маркер, отправки сериализуются очередью; кнопки нет.
- 0.2.10: баланс снова работает на DSH 0.2.3-alpha.4, где сервис аккаунта переименован в `deepseekAccount`; плагин читает его первым и падает обратно на `accountController` для 0.2.2. При отсутствии обоих — лог `balance-unavailable`. Проверено на DSH 0.2.3-alpha.4.
