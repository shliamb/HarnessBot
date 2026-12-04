# SPEC: client

## Суть работы

Браузерная страница настроек Telegram-бота в разделе «Плагины»: ввод токена бота (write-only, через credentials) и Telegram ID администратора (volatile-поле конфига плагина). Страница не показывает сохранённый токен.

## Входные данные

- `ctx.slots` — слот `plugins.bundle.config`, ключ `@shliamb/dsh-telegram-bot`.
- `ctx.locale` — словари `settings.telegramBot` (ru/en).
- `ctx.remote.credentials` — `describe([ref])`, `set(ref, value)`, `unset(ref)`.
- `ctx.configForms.get('telegram-bot')` — снапшот конфига с `adminUserId`.
- `ctx.configForms` / `ctx.remote` события `credentials/reference-updated`, `settings/document-updated`.
- `ctx.logger` для предупреждений.

## Выходные данные

- React-страница с полями «Токен бота» (`SettingsSecretField`, статус «настроен/не настроен») и «Твой Telegram ID» (`SettingsValueField`, numeric).
- Кнопка «Сохранить»; статус сохранения и ошибки.
- Запись токена в credentials ref `DSH_TELEGRAM_BOT_TOKEN` (значение не читается обратно).
- Запись `adminUserId` в конфиг плагина через `ConfigForm.set`.
- `lib/client.js` — CJS-бандл в формате `window.__ModuleLoader__.load({ id, factory })`.
- Слоты: `plugins.bundle.config` (низ карточки), `plugins.row.config` (отдельная страница строки `telegram-bot`), `plugins.detail.actions` (кнопка «Настроить» в шапке).

## Логика (Вариации)

1. `apply` регистрирует словари и три слота: `plugins.bundle.config` (ключ `@shliamb/dsh-telegram-bot`), `plugins.row.config` (ключ `@shliamb/dsh-telegram-bot#telegram-bot`) и `plugins.detail.actions` (`id: telegram-bot-configure`).
2. Кнопка «Настроить» в шапке карточки скроллит к `[data-plugin-config]`; строка `telegram-bot` открывает отдельную страницу с формой.
3. На монтировании страница вызывает `credentials.describe([TOKEN_REF])`, чтобы узнать `configured`/`writable`; значение не запрашивается.
4. `adminUserId` читается из `ConfigFormSnapshot.value`; поле стартует с текущего числа.
5. «Сохранить»: валидирует ID (положительное целое); если введён новый токен — `credentials.set`, затем `configForm.set('adminUserId', id)`.
6. Токен не отправляется, если поле пустое; пустое поле сохраняет текущий токен.
7. Подписка `credentials/reference-updated` обновляет статус токена; `configForm.subscribe` обновляет поле админа.
8. Ошибки сохранения показываются текстом, страница остаётся доступной.
9. Тексты ru/en через `ctx.locale`.

10. Язык страницы — активная локаль Web-интерфейса DSH (`ctx.locale`); зарегистрированы только `ru` и `en`, для остальных языков действует fallback на `en`.

## Обработка ошибок

- Нет `configForms` или статус `unavailable` → сообщение «Настройки недоступны», поля disabled.
- `credentials.describe`/`set` вернул `ok: false` → «Не удалось сохранить».
- ID не число/≤ 0 → «ID должен быть положительным целым числом».
- `form.set` вернул false (stale revision/недоступно) → ошибка сохранения, повтор.
- Клиентский бандл не загружен (нет `dsh.client`/`exports["./client"]`) → страница не появляется; Host-плагин работает.
- `import failed: exports is not defined` → в tsdown `intro`/`banner`/`footer` должны лежать в `outputOptions`, иначе CJS-обёртка не создаёт `module`/`exports`.
