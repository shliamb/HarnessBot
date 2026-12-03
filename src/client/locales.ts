/** Settings-page copy for the Telegram bridge bundle. */

export const NS = 'settings.telegramBot'

export const ru = {
  intro: 'Токен бота хранится в защищённом хранилище DSH и никогда не показывается на странице. ID администратора — в настройках плагина.',
  token: 'Токен бота',
  tokenHint: 'Вставь новый токен, чтобы заменить сохранённый. Пустое поле оставляет текущий.',
  tokenConfigured: 'настроен',
  tokenMissing: 'не настроен',
  admin: 'Твой Telegram ID',
  adminHint: 'Числовой ID аккаунта Telegram, с которого можно управлять ботом.',
  adminPlaceholder: 'например, 123456789',
  configure: 'Настроить',
  save: 'Сохранить',
  saving: 'Сохраняю…',
  saved: 'Сохранено. Бот перезапускает подключение.',
  invalidAdmin: 'ID должен быть положительным целым числом.',
  saveFailed: 'Не удалось сохранить. Попробуй ещё раз.',
  unavailable: 'Настройки плагина сейчас недоступны.',
  loading: 'Загружаю настройки…',
} as const

export const en = {
  intro: 'The bot token is stored in credentials and is never shown on this page. The admin Telegram ID is part of the plugin settings.',
  token: 'Bot token',
  tokenHint: 'Paste a new token to replace the stored one. An empty field keeps the current token.',
  tokenConfigured: 'configured',
  tokenMissing: 'not configured',
  admin: 'Your Telegram ID',
  adminHint: 'Numeric Telegram account ID allowed to control the bot.',
  adminPlaceholder: 'for example, 123456789',
  configure: 'Configure',
  save: 'Save',
  saving: 'Saving…',
  saved: 'Saved. The bot is reconnecting.',
  invalidAdmin: 'The ID must be a positive integer.',
  saveFailed: 'Could not save. Please retry.',
  unavailable: 'Plugin settings are unavailable right now.',
  loading: 'Loading settings…',
} as const

export type TelegramSettingsLocaleKey = keyof typeof ru
