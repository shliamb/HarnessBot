# SPEC: state

## Суть работы

Долговременные привязки Telegram-чата к рабочему пространству и сессии DSH. Основное хранилище — домен `telegram_bridge` в `ctx.storageDomain`; при недоступности storage работает memory-only fallback.

## Входные данные

- `ctx.storageDomain` (JSON backend; опционально).
- `ChatBindingSchema` (zod): `chatId`, `userId`, `activeWorkspaceId?`, `activeSessionId?`, `locale?`, `sound?`, `updatedAt`.
- `BindingStore.open(facility, logger)`.
- Запросы `get(chatId)`, `set(binding)`, `entries()`, `sessionChat(sessionId)`, `close()`.

- `sound?: boolean` — глобальный звук уведомлений для чата (по умолчанию `true`).
- Декларация таблицы использует ключ `valueSchema` (а не `schema`): именно его storage-domain вызывает при чтении каждой записи.

## Выходные данные

- Открытый домен `telegram_bridge` v1, таблица `chats`.
- Синхронные чтения из памяти, асинхронная запись в домен.
- Запись `ChatBinding` с обновлённым `updatedAt`.
- `sessionChat()` — обратный поиск чата по активной сессии.

## Логика (Вариации)

1. `open()` пытается открыть домен `{ name: 'telegram_bridge', version: 1, invalidRecords: 'backup-and-skip', tables: { chats: { valueSchema: ChatBindingSchema } } }`.
2. Если домен уже открыт старым runtime при HMR, повторить попытку до 30 раз по 100 мс; это сохраняет привязки при перезагрузке плагина.
3. Загрузить все записи `chats` в память; `get` читает память.
4. `set` сначала обновляет память, затем `table.put`; ошибка записи логируется, память остаётся актуальной.
5. `entries` — снимок всех привязок; `sessionChat` ищет чат по `activeSessionId`.
6. `close` закрывает домен.
7. Если storageDomain отсутствует или `open` упал — memory-only, лог `state-unavailable`/`state-open-failed`.

## Обработка ошибок

- `storageDomain` недоступен → memory-only, бот продолжает работать.
- `open`/`invalid-record` → лог, memory-only; при рестарте привязки могут потеряться.
- Ошибка `put` → лог `state-write-failed`, память остаётся; повторить при следующем изменении.
- Нет активной привязки для сессии → `sessionChat` возвращает `undefined`, события игнорируются.
