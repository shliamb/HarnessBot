# SPEC: bridge

## Суть работы

Оркестрация между Telegram и DSH: привязка чат→пространство/сессия, выбор фокусной сессии, отправка текста в `sessionController.prompt`, подписка на события хода, уведомления о завершении в других сессиях, сжатие истории и процент контекста.

## Входные данные

- Входящий текст/команды/callback из Telegram.
- `session/event`: `turn/start`, `assistant/message`, `tool/call`, `tool/result`, `turn/end`, `approval/asked`.
- `agent/status`.
- `ctx.workspaceRegistry`, `ctx.sessionController`, `ctx.tokenMeter`, `ctx.sessionProjections`, `ctx.commands`.
- `compaction` не инжектится: ручное сжатие выполняется командой `/compact`, зарегистрированной preset-ом сессии.

## Выходные данные

- `commands.execute(agent, '/compact', [], timeout)` и локализованный результат сжатия; процент контекста из projection view (`projectedTokens ?? pressureTokens`); после сжатия — обновлённый процент.
- Переиспользование пустого черновика сессии вместо создания дубля.
- Понятные ошибки на языке пользователя.

- Текст «В Web ожидается ответ/подтверждение: workspace / session» для неактивных запросов, если Web не ответил за 15 с; уведомление не забирает запрос.

- Последний ответ агента при открытии сессии: `sessionQuery.readSurface(sessionId)` → последний `assistant/message` с текстом; сравнение `seq` с маркером доставки `(chatId, sessionId)`; отправка только если ответ новый. Вопрос пользователя не повторяется, токены не тратятся.

## Логика (Вариации)

1. Привязка: `chatId → activeWorkspaceId/activeSessionId`.
2. Выбор фокусной сессии: сохранённая → самая свежая неархивная по `updatedAt` → нет.
3. Если сессии нет — `sessionController.create({ workspaceId })`. Перед созданием ищется пустая (`blank`) сессия пространства и переиспользуется через `create({ workspaceId, sessionId })`, чтобы «Новая сессия» не плодила черновики.
4. Входящий текст → `prompt({ requestId: telegram:<chat>:<msgId>, mode: 'queue' })`.
5. `turn/end` классифицировать: `completed`, `error`, `aborted`, `max-tokens`, `interrupted`.
6. Фильтровать subagent-сессии; пространство определять по `session.header.cwd` через `resolveByPath`.
7. Сжатие: только idle; `commands.execute(agent, '/compact', [], timeout)` — тот же preset-scoped обработчик, что в Web. Процент — `sessionProjections.snapshot(session, ['contextPressure'])`, брать `projectedTokens ?? pressureTokens`: `pressureTokens` — расход последнего запроса и не видит сжатие, `projectedTokens` учитывает compaction. Кэша нет; после `runCompact` и при каждом открытии меню значение читается заново.
8. Reply на сообщение бота: карта `messageId→sessionId`; после рестарта — активная привязка.

### Phase 1 (реализовано в `src/index.ts`)

- Привязка: `chatId → activeWorkspaceId/activeSessionId` в `BindingStore`.
- При выборе пространства `activeSessionId` сбрасывается.
- При тексте: первая неархивная сессия пространства или `sessionController.create({ workspaceId })`.
- `sessionController.prompt` с `requestId = telegram:<chatId>:<messageId>`, `mode: 'queue'`.
- `session/event` фильтруется: subagent — пропустить; сессия должна быть либо активной привязкой (`store.sessionChat`), либо отслеживаемой после Telegram-промпта (`runtime.sessionChats`).
- `turn/start`/`tool/call`/`assistant/message`/`turn/end` управляют одним progress-сообщением и отправкой текста.
- Completion-уведомления для неактивных сессий — следующий шаг Phase 2.2.

### Сессии (Phase 1.2)

- `listSessions(workspace)`: `sessionController.list({}, timeout)`, фильтр по `workspace.sessionIds`, `archivedSessionIds` и `origin === 'subagent'`, сортировка по `updatedAt`.
- Fallback при ошибке списка — `workspace.sessionIds` без названий.
- `visibleSessions` отбрасывает `blank`: пустая сессия — черновик, а не пункт выбора.
- `sessionTitle`: `blank` → «Новая сессия»; иначе `projections.values.title`; fallback `Сессия <id8>`.
- `activeSessionId` хранится в привязке; смена пространства его сбрасывает.
- Если видимых сессий 0 — новая создаётся (или переиспользуется черновик) при первом тексте; если 1 — выбирается автоматически; если >1 — picker и `pendingPrompt`.
- В picker: `✅` — текущая, `🟢` — работает, `⚪` — ожидает; пустые черновики не показываются, кнопка «Новая сессия» одна.

### Параллельные пространства и сессии

- При `prompt` из Telegram `runtime.sessionChats.set(sessionId, chatId)`; мапа не сбрасывается при переключении пространства/сессии.
- `chatForSession` сначала смотрит `sessionChats`, затем активную привязку; по этому chat идут progress, финальный текст, approvals/questions.
- `runtime.progress` ключуется `sessionId`, поэтому у каждого хода своё сообщение и свой throttle; несколько сессий обновляются параллельно.
- `turn/end` удаляет `progress` и `sessionChats` для этой сессии; после рестарта Host мапа теряется (in-memory).
- `editProgress` не теряет последнюю стадию: при throttle сохраняет `pendingText` и применяет таймером через 1.5 с; `turn/end`/ошибка очищают таймер.

### Управление и интерактив (Phase 1.3 / 2)

- `getSessionContextLabel`: `resolveAgent` + `sessionProjections.snapshot(..., ['contextPressure'])`; `projectedTokens ?? pressureTokens`, без кэша; fallback на `tokenMeter.contextPressure` для старых Host.
- `getBalance`: `deepseekAccount.getBalance` (DSH 0.2.3+), fallback `accountController.getBalance` (0.2.2), кэш 60 с; формат `$`/`¥`. Если сервиса нет — `—` и лог `balance-unavailable`.
- `runCompact`: idle-проверка, `commands.execute(agent, '/compact')`, маппинг результата (успех/нет истории/занято/отменено/изменено/резюме/commit/persistence), показ нового процента из projection view.
- `stopActive`: `agent.cancel({ kind: 'user' })`.
- `handleApproval`: для сессии, привязанной к чату или отслеживаемой после Telegram-промпта; иначе `next()`; 10 минут; outcome.
- `handleQuestion`: для привязанной сессии — single-select, multi-select, вариант без options, «Свой ответ» и «Пропустить»; вопросы сериализуются по чату; для непривязанного/неподдерживаемого вопроса — `next()`; 10 минут.
- После `turn/end`: проверка низкого баланса (USD ≤ threshold, не чаще 6 ч).

- `runCompact` вызывает preset-команду `/compact` через `commands`, потому что корневой `compaction-basic` в web-профиле отключён, а сервис живёт в scope preset.

9. Интерактив: listeners `user-questions/request`/`approval/request` регистрируются с `prepend: true`. Запрос забирает Telegram только при `binding.activeSessionId === sessionId`; иначе `next()` в Web, а через 15 с без ответа — текст в Telegram с workspace/session (непривязанная — в админ-чат). Это не даёт Web-answerer перехватить вопрос активной Telegram-сессии.

10. Catch-up при открытии сессии: `readSurface` отдаёт текущую поверхность (live или persisted), последний `assistant/message` даёт `{ seq, text }`. Маркер `deliveredSeq(chatId, sessionId)` хранится в `telegram_bridge.delivered` и обновляется после успешной отправки (live и catch-up). `seq` — стабильный монотонный ID события, поэтому повторное открытие не дублирует ответ; Telegram не даёт боту читать историю чата, поэтому сравнение с `message_id` невозможно. Отправки сериализуются очередью по `(chatId, sessionId)`.

11. Входящие файлы: Telegram document/photo/audio/voice/video/video_note/animation становятся `PendingFile[]` в `PendingPrompt`; при выборе сессии файлы скачиваются через `getFile` и загружаются в целевую сессию (`uploadImageStream` для JPEG/PNG/WebP/GIF, иначе `uploadStream`), после чего промпт уходит частями `text` + `file(receiptId)`. HEIC и неподдерживаемые картинки принимаются как обычные файлы. Если сессия выбирается через picker, файлы ждут выбора как Telegram `file_id`, потому что receipt привязан к сессии. Лимит скачивания Bot API — 20 МБ.
12. Исходящие файлы: событие `deliverables/presented` (log-only) запоминает файлы хода; после `turn/end` бот отправляет их через `sendDocument` в привязанный чат. Доставка идёт по очереди с текстом ответа, дедуплицируется по `seq` события и индексу файла. Catch-up при открытии сессии читает `listEvents`/`readSession`, берёт последний ход с `deliverables/presented` (или возобновляет частично отправленное событие) и досылает только неотправленное. Файлы >50 МБ и отсутствующие пути логируются, пользователь получает короткое уведомление, событие отмечается обработанным.

## Обработка ошибок

- `session/writer-held` → сессия занята другим процессом.
- `session/not-found` → очистить привязку, выбрать заново.
- `workspace/not-found` → показать picker.
- `session/agent-busy` → выбрать другую сессию.
- `busy/cancelled/changed/summary/commit/persistence` при сжатии → понятные тексты.
- subagent/чужое пространство → не уведомлять.
