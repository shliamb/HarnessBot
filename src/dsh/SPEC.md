# SPEC: dsh

## Суть работы

Узкий фасад над Host-сервисами DSH: workspaceRegistry, sessionController, agents, tokenMeter, sessionProjections, sessionQuery, deepseekAccount/accountController (баланс), commands, credentials. Только type-only/локальные структурные типы, без runtime-импортов `@deepseek-ai/dsh-*`.

## Входные данные

- Cordis `Context`.
- Имена сервисов DSH и их публичные методы.
- Версия DSH, с которой проверена совместимость: `0.2.3-alpha.4` (0.2.2-alpha.3 поддержан fallback-сервисом аккаунта).

## Выходные данные

- Типизированные методы: `listWorkspaces`, `listSessions`, `resolveAgent`, `createSession`, `prompt`, `compact` (через `commands.execute('/compact')`), `contextPercent`, `resolveToken`.
- `sessionProjections.snapshot(session, ['contextPressure'])` — единственный публичный источник `projectedTokens`; `tokenMeter.contextPressure()` возвращает только `pressureTokens`/`contextWindow`.
- `sessionQuery.readSurface(sessionId)` — текущая поверхность сессии (live-preferred, с persisted fallback), из неё берётся последний `assistant/message` для catch-up при открытии сессии. Чтение не активирует сессию и не тратит токены; сервис опционален.
- `deepseekAccount.getBalance(client)` — баланс в DSH 0.2.3+; `accountController.getBalance(client)` — fallback для 0.2.2. Оба возвращают `{ status: 'ready', value, bonusWallets } | { status: 'failed' } | null`.
- Нормализованные ошибки DSH.

## Логика (Вариации)

1. Определить локальные интерфейсы для используемых сервисов.
2. `ctx.get()` для опциональных `tokenMeter`/`sessionProjections`/`sessionQuery`/`deepseekAccount`/`accountController`; `commands` обязателен и добавлен в `inject`. Баланс: сначала `deepseekAccount`, затем `accountController`.
3. `resolveAgent` возвращает `{ agent }` или `{ error }`; ошибки нормализовать.
4. `prompt` вызывать напрямую с `AbortSignal`.
5. Сжатие — не через корневой `compaction`, а командой `/compact` через `commands.execute`, потому что backend живёт в preset-scope.
6. Никаких runtime-импортов DSH; только type-only.
7. При обновлении DSH перечитать сигнатуры и обновить этот SPEC.

8. Файловые вложения: `ctx.get('fileUploads')` даёт `uploadStream` (любой файл) и `uploadImageStream` (картинка с проверкой типа/лимитов). Оба возвращают `receiptId`, привязанный к сессии; `sessionController.prompt` принимает часть `{ type: 'file', receiptId }`. Для catch-up файлов `sessionQuery.listEvents` даёт лёгкий список событий, а `sessionQuery.readSession` — полный лог с данными `deliverables/presented`; `readSurface` для этого не подходит, потому что файловые события не surface.

## Обработка ошибок

- Сервис отсутствует → опциональная функция недоступна.
- Несовпадение формы ответа → лог, понятная ошибка.
- Ошибки DSH нормализуются в `{ code, message }`.
