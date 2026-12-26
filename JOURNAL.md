# JOURNAL

<!-- Append-only. Формат: [YYYY-MM-DD HH:MM] [Модуль] Краткое изменение. -->

[2026-12-03 01:46] [docs] Atlas инициализирован; записаны MEMORY.md и 6 SPEC.md для Telegram-плагина (progress-edit, меню, сжатие, ru/en).
[2026-12-03 11:27] [telegram-bot] Phase 0: бандл собран и установлен, standalone /start прошёл; для загрузки в DSH нужен рестарт.
[2026-12-03 11:37] [logging] Добавлен файловый лог ошибок (JSONL, 0600, ротация 2 МБ × 3), редактирование токена и команда /logs.
[2026-12-03 12:03] [telegram-bot] Phase 1.1: inline-выбор пространства, текст в сессию, progress-сообщение, финальный текст, привязки в storageDomain.
[2026-12-03 12:29] [telegram-bot] Phase 1.2: выбор сессии/ветки после пространства, pendingPrompt, /new, названия из projections.
[2026-12-03 12:53] [telegram-bot] Rich Markdown/HTML output, H1-баланс и цветное меню, звук on/off, сжатие с %, /stop, /status, low-balance warning, approvals/questions кнопками.
[2026-12-03 13:46] [telegram-bot] Added /admin (logs+restart), fixed /compact via commands, rounded balance, stop confirmation, startup greeting, simplified menu, fixed storage valueSchema.
[2026-12-03 17:55] [telegram-bot] Added client settings page (token write-only via credentials, admin ID via volatile config), auto-restart on settings/credentials events, v0.2.0 installable tarball.
[2026-12-03 18:31] [telegram-bot] Fixed restart via pnpm, token retry, per-session event routing and progress coalescing for parallel workspaces.
[2026-12-03 18:42] [telegram-bot] Fixed client bundle CJS wrapper (exports is not defined), added top Configure action and row settings page; verified in headless Web UI.
[2026-12-03 18:58] [docs] README.md переведён на английский, добавлен README.ru.md; созданы .gitignore и LICENSE, архив 0.2.0 пересобран; проверка на токен/ID чистая.
[2026-12-03 19:26] [release] Опубликован @shliamb/dsh-telegram-bot@0.2.1 в npm; профиль web переключён с link на registry, UI и настройки проверены; для загрузки npm-копии нужен рестарт Host.
[2026-12-04 01:12] [telegram-bot] Исправлен поток вопросов: по одному, multi-select, свой текст и пропуск; текст при вопросе больше не уходит в очередь; батчи сериализуются. Опубликован и установлен 0.2.4, нужен рестарт Host.
[2026-12-04 11:26] [src/index.ts] Released 0.2.5: projectedTokens context meter, draft-session reuse/hidden picker with ✅ current, default English command scope, binding locale sync, i18n audit.
[2026-12-04 12:35] [src/index.ts] Released 0.2.6: prepended question/approval listeners, active-Telegram-session routing, 15s Web-waiting text notices with workspace/session (admin fallback), logs; npm and profile updated, Host restart pending.
[2026-12-04 13:11] [src/index.ts] Released 0.2.7: context percent from sessionProjections projection view (projectedTokens), removed 15s cache and forced menu/status refresh; compact shows waiting state without buttons; removed redundant question keyboard clear; npm published and profile updated.
[2026-12-04 13:31] [src/index.ts] Released 0.2.8: replaced grammY InlineKeyboard import with a local Bot API keyboard builder, fixing 'InlineKeyboard is not a constructor' after plugin reload; verified by a Telegram question with a working Yes button; npm and profile updated.
[2026-12-06 18:28] [src/telegram] 0.2.9: автоматический catch-up последнего ответа при открытии сессии (sessionQuery + маркер delivered); локальная сборка, npm/git/профиль web не тронуты.
[2026-12-06 22:51] [src/telegram] 0.2.9 опубликован в npm (`latest`) и GitHub; профиль web переключён с локального tarball на registry 0.2.9, плагин перезагружен, бот polling.
[2026-12-13 22:21] [src/telegram] 0.2.10: баланс снова работает на DSH 0.2.3-alpha.4 через deepseekAccount (+ fallback accountController); опубликовано в npm/git, профиль web обновлён.
[2026-12-27 00:54] [src/files] 0.3.0: inbound Telegram files/photos/albums via fileUploads and outbound present files via deliverables/presented with durable per-file dedupe and catch-up; smoke-tested against fake Telegram/DSH, built and packed.
