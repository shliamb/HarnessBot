# SPEC: state

## Суть работы

Долговременные привязки Telegram-чата к рабочему пространству и сессии DSH. Основное хранилище — домен `telegram_bridge` в `ctx.storageDomain`; при недоступности storage работает memory-only fallback.

## Входные данные

- `ctx.storageDomain` (JSON backend; опционально).
- `ChatBindingSchema` (zod): `chatId`, `userId`, `activeWorkspaceId?`, `activeSessionId?`, `locale?`, `sound?`, `updatedAt`.
- `DeliverySchema` (zod): `chatId`, `sessionId`, `seq`, `at` — маркер последнего ответа агента, уже показанного в чате.
- `BindingStore.open(facility, logger)`.
- Запросы `get(chatId)`, `set(binding)`, `entries()`, `sessionChat(sessionId)`, `deliveredSeq(chatId, sessionId)`, `setDeliveredSeq(chatId, sessionId, seq)`, `close()`.

- `sound?: boolean` — глобальный звук уведомлений для чата (по умолчанию `true`).
- Декларация таблицы использует ключ `valueSchema` (а не `schema`): именно его storage-domain вызывает при чтении каждой записи.

## Выходные данные

- Открытый домен `telegram_bridge` v1, таблицы `chats` и `delivered`.
- Синхронные чтения из памяти, асинхронная запись в домен.
- Запись `ChatBinding` с обновлённым `updatedAt`.
- `sessionChat()` — обратный поиск чата по активной сессии.
- `deliveredSeq()` — `seq` последнего доставленного assistant-события для пары `chatId:sessionId`; `setDeliveredSeq()` обновляет запись на месте.

## Логика (Вариации)

1. `open()` пытается открыть домен `{ name: 'telegram_bridge', version: 1, invalidRecords: 'backup-and-skip', tables: { chats: { valueSchema: ChatBindingSchema }, delivered: { valueSchema: DeliverySchema } } }`.
2. Если домен уже открыт старым runtime при HMR, повторить попытку до 30 раз по 100 мс; это сохраняет привязки при перезагрузке плагина.
3. Загрузить все записи `chats` и `delivered` в память; `get`/`deliveredSeq` читают память.
4. `set` сначала обновляет память, затем `table.put`; ошибка записи логируется, память остаётся актуальной.
5. `entries` — снимок всех привязок; `sessionChat` ищет чат по `activeSessionId`.
6. `setDeliveredSeq` пишет запись по ключу `chatId:sessionId` (`{ seq, at }`), затем обрезает таблицу до 500 самых свежих по `at`; старые записи удаляются и из памяти, и из домена.
7. `close` закрывает домен.
8. Если storageDomain отсутствует или `open` упал — memory-only, лог `state-unavailable`/`state-open-failed`.
9. Таблица `delivered` аддитивная: старый файл без неё читается как пустая, версия домена остаётся 1. Текст ответа не хранится — только `seq`, поэтому файл не разрастается от длины сообщений.

10. Доставка файлов агента (`deliverables`): таблица `deliverables` домена `telegram_bridge` хранит `DeliverableRecord { chatId, sessionId, seq, pendingSeq?, pendingFiles?, at }`. `seq` — последнее полностью доставленное событие `deliverables/presented`; `pendingSeq`/`pendingFiles` — частично отправленное событие и номера уже отправленных файлов. `deliverableRecord()` читает прогресс, `setDeliverableProgress()` upsert-ит запись и обрезает таблицу до 500 самых свежих. Таблица аддитивная, версия домена остаётся 1.

## Обработка ошибок

- `storageDomain` недоступен → memory-only, бот продолжает работать.
- `open`/`invalid-record` → лог, memory-only; при рестарте привязки могут потеряться.
- Ошибка `put` → лог `state-write-failed`, память остаётся; повторить при следующем изменении.
- Ошибка удаления при prune → лог `state-prune-failed`, запись остаётся в домене.
- Нет активной привязки для сессии → `sessionChat` возвращает `undefined`, события игнорируются.
