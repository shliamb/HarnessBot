/**
 * @shliamb/dsh-telegram-bot — Telegram bridge for DeepSeek Harness.
 *
 * Telegram workspace picker, text prompts into the selected DSH Session, one
 * edited progress message per Turn, and plain final text. All Host services
 * are described locally; no DSH package is imported at runtime.
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { openSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { Bot, InputFile, type Context } from 'grammy'
import z from '@deepseek-ai/schemastery'
import { createPluginLogger, type PluginLogger } from './logging/index.js'
import { BindingStore, type ChatBinding } from './state/index.js'

export const name = 'telegram-bot'
export const inject = ['workspaceRegistry', 'sessionController', 'credentials', 'commands']

/**
 * grammY's browser entry (`grammy/web`) does not export `InlineKeyboard`, and
 * the Host can resolve that condition after a plugin reload. Keep a minimal
 * builder that serializes to the Bot API inline-keyboard shape.
 */
class InlineKeyboard {
  readonly inline_keyboard: Array<Array<{ text: string; callback_data: string }>> = []
  #nextRow = true

  text(text: string, callbackData: string): this {
    if (this.#nextRow) {
      this.inline_keyboard.push([])
      this.#nextRow = false
    }
    this.inline_keyboard[this.inline_keyboard.length - 1]!.push({ text, callback_data: callbackData })
    return this
  }

  row(): this {
    this.#nextRow = true
    return this
  }
}

type Locale = 'ru' | 'en'

interface Workspace {
  readonly id: string
  readonly title: string
  readonly path: string
  readonly sessionIds: readonly string[]
}

interface WorkspaceRegistry {
  list(): Workspace[]
  get(id: string): Workspace | undefined
  readonly archivedSessionIds: readonly string[]
}

interface SessionSummary {
  readonly sessionId: string
  readonly updatedAt: number
  readonly running: boolean
  readonly blank: boolean
  readonly origin?: 'subagent'
  readonly projections?: {
    readonly values?: {
      readonly title?: unknown
    }
  }
}

interface Agent {
  readonly status: 'idle' | 'running'
  readonly session: { readonly id: string }
  readonly ctx: { get(name: string): unknown }
  cancel(cause: { kind: 'user' }): void
}

interface SessionController {
  list(request: unknown, signal: AbortSignal): Promise<{ items: SessionSummary[] }>
  create(request: { workspaceId?: string; cwd?: string; sessionId?: string }): Promise<{ sessionId: string }>
  resolveAgent(sessionId: string): Promise<{ agent?: Agent; error?: { code: string; message: string } }>
  prompt(
    request: {
      requestId: string
      sessionId: string
      mode: 'queue' | 'steer'
      content: PromptContentPart[]
    },
    signal: AbortSignal,
  ): Promise<{ accepted: true }>
}

type PromptContentPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'file'; readonly receiptId: string }

/**
 * Host upload service for Telegram files. Receipts are scoped to one Session,
 * so a file is uploaded only after the target Session is chosen.
 */
interface FileUploads {
  uploadStream(request: {
    readonly sessionId: string
    readonly data: AsyncIterable<Uint8Array>
    readonly signal?: AbortSignal
    readonly name?: string
  }): Promise<{ readonly receiptId: string }>
  uploadImageStream(request: {
    readonly sessionId: string
    readonly data: AsyncIterable<Uint8Array>
    readonly mediaType: string
    readonly signal?: AbortSignal
    readonly name?: string
  }): Promise<{ readonly receiptId: string }>
}

interface ContextPressure {
  pressureTokens?: number
  projectedTokens?: number
  contextWindow?: number
}

interface TokenMeter {
  contextPressure(session: unknown): {
    pressureTokens?: number
    contextWindow?: number
  }
}

/**
 * The projection registry is the only public source of `projectedTokens`:
 * `tokenMeter.contextPressure()` returns the provider sample alone and cannot
 * see a compaction until the next request reports usage.
 */
interface SessionProjections {
  snapshot(session: unknown, keys?: readonly string[]): {
    values: Record<string, unknown>
  }
}

/**
 * Read-only view over a Session's current model surface, used to replay the
 * last assistant answer when a chat opens a Session. This never prompts the
 * model and costs no tokens.
 */
interface SurfaceEvent {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: Record<string, unknown>
}

interface SessionQuery {
  readSurface(sessionId: string): Promise<{ events: SurfaceEvent[] }>
  listEvents?(sessionId: string): Promise<Array<{ readonly type: string; readonly seq: number }>>
  readSession?(sessionId: string): Promise<{ events: LogEvent[] }>
}

interface LogEvent {
  readonly type: string
  readonly seq: number
  readonly time?: number
  readonly data: Record<string, unknown>
}

interface CommandExecution {
  readonly result: {
    readonly kind: 'success' | 'error'
    readonly text?: string
  }
}

interface CommandsService {
  execute(
    agent: Agent,
    line: string,
    attachments: readonly unknown[],
    signal: AbortSignal,
  ): Promise<CommandExecution | undefined>
}

interface AccountWallet {
  readonly currency: string
  readonly balance: string
}

type AccountBalance = {
  readonly status: 'ready'
  readonly value: readonly AccountWallet[]
  readonly bonusWallets: readonly AccountWallet[]
} | { readonly status: 'failed' }

interface AccountController {
  getBalance(client: {
    version: string
    locale: string
    timezoneOffsetSeconds: number
  }): Promise<AccountBalance | null>
}

type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

interface ApprovalRequest {
  readonly agent: Agent
  readonly toolName: string
  readonly callId?: string
  readonly reason?: string
  readonly signal?: AbortSignal
}

interface AskQuestionOption {
  readonly label: string
  readonly description?: string
}

interface AskQuestionItem {
  readonly id: string
  readonly question: string
  readonly detail?: string
  readonly header?: string
  readonly options?: readonly AskQuestionOption[]
  readonly multiSelect?: boolean
}

interface AskQuestionRequest {
  readonly questions: readonly AskQuestionItem[]
  readonly agent?: Agent
  readonly signal?: AbortSignal
  readonly wait?: unknown
}

interface AskQuestionAnswerItem {
  readonly id: string
  readonly selected: string[]
  readonly custom?: string
}

interface AskQuestionAnswer {
  readonly answers: AskQuestionAnswerItem[]
}

interface Credentials {
  resolve(ref: string): Promise<{ value: string } | undefined>
}

interface Logger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

interface DshSession {
  readonly id: string
  readonly header: {
    readonly origin?: 'subagent'
    readonly cwd?: string
  }
}

interface DshSessionEvent {
  readonly type: string
  readonly seq?: number
  readonly data: Record<string, unknown>
}

interface ListenerOptions {
  /** Add this listener ahead of listeners registered earlier for the event. */
  prepend?: boolean
}

interface HarnessContext {
  readonly logger: Logger
  get(name: string): unknown
  effect(create: () => void | (() => void | Promise<void>)): unknown
  on(event: 'session/event', listener: (session: DshSession, event: DshSessionEvent) => void): () => void
  on(event: 'credentials/reference-updated', listener: (ref: string) => void): () => void
  on(event: 'settings/document-updated', listener: (namespace: string, revision: number) => void): () => void
  on(
    event: 'approval/request',
    listener: (request: ApprovalRequest, next: () => Promise<ApprovalOutcome>) => Promise<ApprovalOutcome>,
    options?: ListenerOptions,
  ): () => void
  on(
    event: 'user-questions/request',
    listener: (request: AskQuestionRequest, next: () => Promise<AskQuestionAnswer>) => Promise<AskQuestionAnswer>,
    options?: ListenerOptions,
  ): () => void
}

interface Config {
  readonly allowedUserIds?: readonly number[]
  readonly adminUserId?: number
  readonly botTokenRef?: string
  readonly botToken?: string
  readonly apiRoot?: string
  readonly lowBalanceUsd?: number
  readonly rich?: boolean
}

/**
 * Loader/settings schema. Only `adminUserId` is volatile: it is the one field
 * the Telegram settings page reads back. The bot token lives in credentials and
 * never rides a settings response.
 */
export const Config = z.object({
  adminUserId: z.number().step(1).min(1).volatile(),
  allowedUserIds: z.array(z.number().step(1).min(1)).default([]),
  botTokenRef: z.string().default('DSH_TELEGRAM_BOT_TOKEN'),
  botToken: z.string().role('secret'),
  apiRoot: z.string(),
  lowBalanceUsd: z.number().min(0).default(1),
  rich: z.boolean().default(true),
})

interface TelegramErrorLike {
  readonly error_code?: number
  readonly description?: string
  readonly parameters?: { readonly retry_after?: number }
}

interface ProgressState {
  readonly chatId: number
  readonly messageId: number
  lastEditAt: number
  pendingText?: string
  timer?: ReturnType<typeof setTimeout>
}

interface PendingFile {
  readonly fileId: string
  readonly name: string
  readonly kind: 'file' | 'image'
  readonly mediaType?: string
  readonly size?: number
}

interface PendingPrompt {
  readonly text: string
  readonly messageId: number
  readonly files?: readonly PendingFile[]
}

interface MenuState {
  readonly binding?: ChatBinding
  readonly balance?: string
  readonly context?: string
  readonly sound: boolean
}

interface BalanceCache {
  value?: string
  amount?: number
  currency?: string
  at: number
}

interface PendingApproval {
  readonly chatId: number
  readonly messageId: number
  readonly locale: Locale
  readonly finish: (outcome: ApprovalOutcome) => void
}

type QuestionOutcome = 'answered' | 'skipped' | 'timeout' | 'cancelled'

interface PendingQuestion {
  readonly token: string
  readonly question: AskQuestionItem
  readonly questionIndex: number
  readonly questionTotal: number
  readonly chatId: number
  readonly sessionId: string
  readonly locale: Locale
  readonly multi: boolean
  readonly selected: Set<string>
  readonly finish: (answer: AskQuestionAnswerItem, outcome: QuestionOutcome) => void
  readonly done: Promise<void>
  messageId: number
  awaitingText: boolean
}

interface BotRuntime {
  readonly bot: Bot
  readonly store: BindingStore
  readonly workspaces: WorkspaceRegistry
  readonly sessions: SessionController
  readonly account: AccountController | undefined
  readonly tokenMeter: TokenMeter | undefined
  readonly sessionProjections: SessionProjections | undefined
  readonly sessionQuery: SessionQuery | undefined
  readonly commands: CommandsService | undefined
  readonly fileUploads: FileUploads | undefined
  readonly apiRoot: string
  readonly adminUserId: number | undefined
  readonly allowedUserIds: readonly number[]
  readonly logger: PluginLogger
  readonly progress: Map<string, ProgressState>
  readonly sessionChats: Map<string, number>
  readonly queues: Map<number, Promise<void>>
  readonly pendingPrompt: Map<number, PendingPrompt>
  readonly pendingApprovals: Map<string, PendingApproval>
  readonly pendingApprovalChats: Map<number, string>
  readonly pendingQuestions: Map<string, PendingQuestion>
  readonly pendingQuestionChats: Map<number, string>
  readonly questionQueues: Map<number, Promise<void>>
  readonly balanceCache: BalanceCache
  readonly lowBalanceWarnedAt: Map<number, number>
  readonly answerQueues: Map<string, Promise<void>>
  readonly eventQueues: Map<string, Promise<void>>
  readonly pendingDeliverables: Set<string>
  readonly rich: boolean
  readonly lowBalanceUsd: number
}

const STRINGS = {
  ru: {
    choose: 'Выбери рабочее пространство:',
    active: 'Активное',
    none: 'Пространств пока нет. Создай его в DSH Web.',
    workspace: 'Пространство',
    tool: 'Инструмент',
    workspacesCount: 'Рабочих пространств',
    tokens: 'токенов',
    cmdStart: 'Меню и баланс',
    cmdAdmin: 'Админ-меню',
    write: 'Потом просто напиши текст.',
    refresh: '🔄 Обновить',
    notFound: 'Пространство не найдено',
    selected: 'Открыто',
    thinking: '💭 Думает…',
    writing: '✍️ Пишет ответ…',
    done: '✅ Готово',
    error: '⚠️ Ошибка',
    stopped: '⏹ Остановлено',
    maxTokens: '⚠️ Лимит вывода',
    interrupted: '⚠️ Прервано',
    blocked: '⛔ Заблокировано',
    logsEmpty: 'Логов пока нет.',
    busy: 'Сессия занята другим процессом.',
    sessionMissing: 'Сессия не найдена. Выбери пространство заново.',
    workspaceMissing: 'Пространство не найдено. Выбери заново.',
    noWorkspace: 'Сначала выбери рабочее пространство: /menu',
    selectSession: 'Выбери сессию:',
    noSessions: 'В этом пространстве пока нет сессий. Нажми «Новая сессия» или просто напиши текст.',
    sessionLegend: '✅ — текущая, 🟢 — работает, ⚪ — ожидает',
    webWaitingQuestion: '⏳ В Web ожидается ответ',
    webWaitingApproval: '⏳ В Web ожидается подтверждение',
    webWaitingHint: 'Открой Web, чтобы продолжить.',
    sessions: '🔄 Сессии',
    backToWorkspaces: '◀️ Пространства',
    newSession: '➕ Новая сессия',
    newSessionTitle: 'Новая сессия',
    session: 'Сессия',
    opened: 'Открыто',
    pendingText: 'Выбери сессию — сообщение отправится после выбора.',
    createFailed: 'Не удалось создать сессию.',
    sessionNotFound: 'Сессия не найдена',
    menu: 'Меню',
    balance: 'Баланс',
    context: 'Контекст',
    soundOn: '🔔 Звук: вкл',
    soundOff: '🔕 Звук: выкл',
    workspaces: '📂 Пространства',
    compact: '🗜 Сжать',
    compactHistory: 'Сжать историю?',
    compactUnavailable: 'Сжатие недоступно в этой сессии.',
    compactRunning: 'Идёт работа; сжать можно после завершения.',
    compactNoHistory: 'Нечего сжимать.',
    compactConfirm: 'Старая история будет заменена кратким резюме.',
    compactDone: 'История сжата.',
    compactWorking: '⏳ Сжимаю историю…\nПодождите, пожалуйста.',
    compactResultTitle: 'Сжатие истории',
    stop: '⏹ Стоп',
    stopDone: 'Остановлено.',
    stopIdle: 'Нечего останавливать.',
    status: 'ℹ️ Статус',
    notAvailable: 'н/д',
    noActiveSession: 'Сессия не выбрана.',
    lowBalanceTitle: '⚠️ Низкий баланс',
    lowBalanceText: 'Пополните счёт.',
    home: '🏠 Меню',
    back: '◀️ Назад',
    notSelected: 'не выбрано',
    notSelectedSession: 'не выбрана',
    compactBusy: 'Сжатие уже идёт или агент занят.',
    compactCancelled: 'Сжатие отменено.',
    compactChanged: 'История изменилась; попробуйте ещё раз.',
    compactSummary: 'Не удалось получить резюме.',
    compactCommit: 'Сжатие завершилось не полностью.',
    compactPersistence: 'Не удалось сохранить сессию.',
    statusTitle: 'Статус',
    agent: 'Агент',
    running: 'работает',
    idle: 'ожидает',
    approvalTitle: '🔐 Требуется подтверждение',
    approvalAllow: '✅ Разрешить',
    approvalDeny: '❌ Отклонить',
    approvalAllowed: '✅ Разрешено',
    approvalRejected: '❌ Отклонено',
    approvalTimeout: '⌛ Подтверждение не получено',
    questionTitle: '❓ Вопрос агента',
    questionTimeout: '⌛ Вопрос без ответа',
    questionSelected: 'Выбрано',
    questionHint: 'Нажми вариант или напиши свой ответ текстом.',
    questionMultiHint: 'Отметь варианты и нажми «Готово» — или напиши свой ответ текстом.',
    questionTextOnly: 'Напиши ответ текстом.',
    questionCustom: '✍️ Свой ответ',
    questionCustomPrompt: 'Напиши свой ответ одним сообщением.',
    questionDone: '✅ Готово',
    questionSkip: '⏭ Пропустить',
    questionAnswered: '✅ Ответ отправлен',
    questionSkipped: '⏭ Пропущено',
    questionCancelled: '⌛ Вопрос снят',
    questionNeedOption: 'Выбери хотя бы один вариант.',
    questionWaiting: '❓ Жду ответа',
    approvalTextOnly: 'Сейчас жду подтверждения. Нажми «Разрешить» или «Отклонить».',
    cancel: 'Отмена',
    stopConfirmTitle: '⏹ Остановить работу?',
    stopConfirmText: 'Текущий ход агента будет прерван.',
    stopYes: 'Да, остановить',
    adminTitle: 'Админ-меню',
    adminLogs: '📄 Логи',
    adminRestart: '🔄 Перезапустить Harness',
    restartConfirmTitle: '🔄 Перезапустить Harness?',
    restartConfirmText: 'Текущая работа агента прервётся. Продолжить?',
    restartYes: 'Да, перезапустить',
    restarting: 'Перезапускаю Harness…',
    restartDone: 'Harness перезапускается. Бот вернётся через несколько секунд.',
    accessDenied: 'Нет доступа.',
    logsFailed: 'Не удалось отправить лог.',
    filesUnavailable: 'Приём файлов недоступен: сервис вложений не найден.',
    fileReceiveFailed: 'Не удалось получить файл из Telegram.',
    fileUploadFailed: 'Не удалось передать файл в Harness.',
    fileTooLarge: 'Telegram не отдаёт файлы больше 20 МБ.',
    fileSendFailed: 'Не удалось отправить файл.',
    fileTooBigToSend: 'Файл больше лимита Telegram (50 МБ).',
    fileMissing: 'Файл не найден или недоступен.',
    onlineTitle: 'Harness на связи',
    onlineText: 'Бот запущен и готов к работе.',
    openMenu: 'Меню',
  },
  en: {
    choose: 'Choose a workspace:',
    active: 'Active',
    none: 'No workspaces yet. Create one in DSH Web.',
    workspace: 'Workspace',
    tool: 'Tool',
    workspacesCount: 'Workspaces',
    tokens: 'tokens',
    cmdStart: 'Menu and balance',
    cmdAdmin: 'Admin menu',
    write: 'Then just send text.',
    refresh: '🔄 Refresh',
    notFound: 'Workspace not found',
    selected: 'Opened',
    thinking: '💭 Thinking…',
    writing: '✍️ Writing…',
    done: '✅ Done',
    error: '⚠️ Error',
    stopped: '⏹ Stopped',
    maxTokens: '⚠️ Output limit',
    interrupted: '⚠️ Interrupted',
    blocked: '⛔ Blocked',
    logsEmpty: 'No logs yet.',
    busy: 'The Session is busy in another process.',
    sessionMissing: 'Session not found. Choose the workspace again.',
    workspaceMissing: 'Workspace not found. Choose it again.',
    noWorkspace: 'Choose a workspace first: /menu',
    selectSession: 'Choose a session:',
    noSessions: 'No sessions in this workspace yet. Tap New session or just send text.',
    sessionLegend: '✅ current, 🟢 running, ⚪ idle',
    webWaitingQuestion: '⏳ Web is waiting for an answer',
    webWaitingApproval: '⏳ Web is waiting for approval',
    webWaitingHint: 'Open Web to continue.',
    sessions: '🔄 Sessions',
    backToWorkspaces: '◀️ Workspaces',
    newSession: '➕ New session',
    newSessionTitle: 'New session',
    session: 'Session',
    opened: 'Opened',
    pendingText: 'Choose a session — the message will be sent after selection.',
    createFailed: 'Could not create a session.',
    sessionNotFound: 'Session not found',
    menu: 'Menu',
    balance: 'Balance',
    context: 'Context',
    soundOn: '🔔 Sound: on',
    soundOff: '🔕 Sound: off',
    workspaces: '📂 Workspaces',
    compact: '🗜 Compact',
    compactHistory: 'Compact history?',
    compactUnavailable: 'Compaction is unavailable in this session.',
    compactRunning: 'Work is running; compact after it finishes.',
    compactNoHistory: 'No compactable history.',
    compactConfirm: 'Older history will be replaced by a short summary.',
    compactDone: 'History compacted.',
    compactWorking: '⏳ Compacting history…\nPlease wait.',
    compactResultTitle: 'History compaction',
    stop: '⏹ Stop',
    stopDone: 'Stopped.',
    stopIdle: 'Nothing to stop.',
    status: 'ℹ️ Status',
    notAvailable: 'n/a',
    noActiveSession: 'No session selected.',
    lowBalanceTitle: '⚠️ Low balance',
    lowBalanceText: 'Please top up.',
    home: '🏠 Menu',
    back: '◀️ Back',
    notSelected: 'not selected',
    notSelectedSession: 'not selected',
    compactBusy: 'Compaction is already running or the agent is busy.',
    compactCancelled: 'Compaction cancelled.',
    compactChanged: 'History changed; please retry.',
    compactSummary: 'Could not produce a summary.',
    compactCommit: 'Compaction did not finish cleanly.',
    compactPersistence: 'Could not save the Session.',
    statusTitle: 'Status',
    agent: 'Agent',
    running: 'running',
    idle: 'idle',
    approvalTitle: '🔐 Approval required',
    approvalAllow: '✅ Allow',
    approvalDeny: '❌ Reject',
    approvalAllowed: '✅ Allowed',
    approvalRejected: '❌ Rejected',
    approvalTimeout: '⌛ Approval timed out',
    questionTitle: '❓ Agent question',
    questionTimeout: '⌛ Question timed out',
    questionSelected: 'Selected',
    questionHint: 'Tap an option or reply with your own text.',
    questionMultiHint: 'Select options and tap Done — or reply with your own text.',
    questionTextOnly: 'Reply with text.',
    questionCustom: '✍️ Write my answer',
    questionCustomPrompt: 'Send your answer in one message.',
    questionDone: '✅ Done',
    questionSkip: '⏭ Skip',
    questionAnswered: '✅ Answer sent',
    questionSkipped: '⏭ Skipped',
    questionCancelled: '⌛ Question dismissed',
    questionNeedOption: 'Select at least one option.',
    questionWaiting: '❓ Waiting for your answer',
    approvalTextOnly: 'Approval is pending. Tap Allow or Reject.',
    cancel: 'Cancel',
    stopConfirmTitle: '⏹ Stop the work?',
    stopConfirmText: 'The current agent turn will be interrupted.',
    stopYes: 'Yes, stop',
    adminTitle: 'Admin menu',
    adminLogs: '📄 Logs',
    adminRestart: '🔄 Restart Harness',
    restartConfirmTitle: '🔄 Restart Harness?',
    restartConfirmText: 'The current agent work will be interrupted. Continue?',
    restartYes: 'Yes, restart',
    restarting: 'Restarting Harness…',
    restartDone: 'Harness is restarting. The bot will be back in a few seconds.',
    accessDenied: 'Access denied.',
    logsFailed: 'Could not send the log.',
    filesUnavailable: 'File intake is unavailable: the attachment service was not found.',
    fileReceiveFailed: 'Could not download the file from Telegram.',
    fileUploadFailed: 'Could not pass the file to Harness.',
    fileTooLarge: 'Telegram does not provide files over 20 MB.',
    fileSendFailed: 'Could not send the file.',
    fileTooBigToSend: 'The file exceeds Telegram’s 50 MB limit.',
    fileMissing: 'The file was not found or is not accessible.',
    onlineTitle: 'Harness is online',
    onlineText: 'The bot is running and ready.',
    openMenu: 'Menu',
  },
} as const

type StringKey = keyof typeof STRINGS.ru

/** Commands handled by dedicated grammY handlers; text starting with one is not a question answer. */
const BOT_TEXT_COMMANDS = new Set(['start', 'menu', 'admin', 'new', 'compact', 'stop', 'status', 'logs'])

function t(locale: Locale, key: StringKey): string {
  return STRINGS[locale][key]
}

function localeOf(languageCode: string | undefined): Locale {
  return languageCode?.toLowerCase().startsWith('ru') === true ? 'ru' : 'en'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function codeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

function telegramErrorOf(error: unknown): TelegramErrorLike {
  return typeof error === 'object' && error !== null ? error as TelegramErrorLike : {}
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

function stringField(value: unknown): string | undefined {
  const record = asRecord(value)
  for (const key of ['command', 'cmd', 'script', 'pattern', 'path', 'query']) {
    const candidate = record?.[key]
    if (typeof candidate === 'string' && candidate.length > 0) return candidate
  }
  return undefined
}

function toolDetail(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length === 0) return undefined
  try {
    return stringField(JSON.parse(raw))
  } catch {
    return undefined
  }
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`
}

function splitText(text: string, max: number): string[] {
  if (text.length <= max) return [text]
  const parts: string[] = []
  let rest = text
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n\n', max)
    if (cut < max * 0.5) cut = rest.lastIndexOf('\n', max)
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max)
    if (cut <= 0) cut = max
    parts.push(rest.slice(0, cut).trimEnd())
    rest = rest.slice(cut).trimStart()
  }
  if (rest.length > 0) parts.push(rest)
  return parts
}

const TELEGRAM_DOWNLOAD_LIMIT = 20 * 1024 * 1024
const TELEGRAM_UPLOAD_LIMIT = 50 * 1024 * 1024
const IMAGE_EXTENSIONS: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
}

function safeFileName(value: string | undefined, fallback: string): string {
  const base = basename(value ?? '').split(/[\\/]/).pop() ?? ''
  const cleaned = base.replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').trim()
  return cleaned.length === 0 ? fallback : truncate(cleaned, 180)
}

function imageMediaTypeOf(name: string | undefined, mimeType: string | undefined): string | undefined {
  const mime = mimeType?.toLowerCase()
  if (mime !== undefined && Object.values(IMAGE_EXTENSIONS).includes(mime)) return mime
  const extension = (name ?? '').split('.').pop()?.toLowerCase()
  return extension === undefined ? undefined : IMAGE_EXTENSIONS[extension]
}

async function* singleChunk(data: Uint8Array): AsyncIterable<Uint8Array> {
  yield data
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`telegram-bot: config.${field} must be a non-empty string`)
  }
  return value
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`telegram-bot: config.${field} must be a non-negative number`)
  }
  return value
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    throw new TypeError(`telegram-bot: config.${field} must be a boolean`)
  }
  return value
}

function unwrapVolatile<T>(value: unknown): T | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'object') {
    const get = (value as { get?: unknown }).get
    if (typeof get === 'function') return (get as () => T | undefined).call(value)
  }
  return value as T | undefined
}

function parseConfig(raw: unknown): Config {
  if (raw === undefined || raw === null) raw = {}
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('telegram-bot: config must be an object')
  }
  const value = raw as Record<string, unknown>
  const allowed = value.allowedUserIds
  if (
    allowed !== undefined
    && (!Array.isArray(allowed)
      || !allowed.every(id => typeof id === 'number' && Number.isSafeInteger(id) && id > 0))
  ) {
    throw new TypeError('telegram-bot: config.allowedUserIds must be an array of Telegram user IDs')
  }
  const botTokenRef = optionalString(value.botTokenRef, 'botTokenRef')
  const botToken = optionalString(value.botToken, 'botToken')
  const apiRoot = optionalString(value.apiRoot, 'apiRoot')
  const adminCandidate = optionalNumber(unwrapVolatile(value.adminUserId), 'adminUserId')
  if (adminCandidate !== undefined && (!Number.isSafeInteger(adminCandidate) || adminCandidate <= 0)) {
    throw new TypeError('telegram-bot: config.adminUserId must be a positive Telegram user ID')
  }
  const lowBalanceValue = unwrapVolatile(value.lowBalanceUsd)
  const richValue = unwrapVolatile(value.rich)
  const lowBalanceUsd = lowBalanceValue === undefined ? undefined : optionalNumber(lowBalanceValue, 'lowBalanceUsd')
  const rich = richValue === undefined ? undefined : optionalBoolean(richValue, 'rich')
  return {
    allowedUserIds: (allowed as number[] | undefined) ?? [],
    ...(adminCandidate === undefined ? {} : { adminUserId: adminCandidate }),
    ...(botTokenRef === undefined ? {} : { botTokenRef }),
    ...(botToken === undefined ? {} : { botToken }),
    ...(apiRoot === undefined ? {} : { apiRoot }),
    ...(lowBalanceUsd === undefined ? {} : { lowBalanceUsd }),
    ...(rich === undefined ? {} : { rich }),
  }
}

async function resolveToken(config: Config, credentials: Credentials | undefined): Promise<string | undefined> {
  if (config.botToken !== undefined) return config.botToken
  if (credentials === undefined) return undefined
  const ref = config.botTokenRef ?? 'DSH_TELEGRAM_BOT_TOKEN'
  const resolved = await credentials.resolve(ref)
  return resolved?.value
}

async function resolveBotToken(
  ctx: HarnessContext,
  config: Config,
  credentials: Credentials | undefined,
  signal: AbortSignal,
): Promise<string | undefined> {
  // HMR can briefly reload us before the credentials service is addressable.
  // Retry instead of entering a permanent token-missing state.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const active = (ctx.get('credentials') as Credentials | undefined) ?? credentials
    const token = await resolveToken(config, active)
    if (token !== undefined) return token
    if (signal.aborted) return undefined
    await sleep(300, signal)
  }
  return undefined
}

function commandsFor(locale: Locale): Array<{ command: string; description: string }> {
  return [{
    command: 'start',
    description: t(locale, 'cmdStart'),
  }]
}

function adminCommandsFor(locale: Locale): Array<{ command: string; description: string }> {
  return [
    ...commandsFor(locale),
    {
      command: 'admin',
      description: t(locale, 'cmdAdmin'),
    },
  ]
}

async function installCommands(bot: Bot, logger: PluginLogger, adminUserId: number | undefined): Promise<void> {
  try {
    // Every non-ru interface falls back to English, including languages that
    // have no dedicated list. Telegram uses the default list for those.
    await bot.api.setMyCommands(commandsFor('en'))
    await bot.api.setMyCommands(commandsFor('ru'), { language_code: 'ru' })
    await bot.api.setMyCommands(commandsFor('en'), { language_code: 'en' })
    if (adminUserId === undefined) return
    // Only the admin sees /admin in the Telegram command list.
    await bot.api.setMyCommands(adminCommandsFor('en'), {
      scope: { type: 'chat', chat_id: adminUserId },
    })
    await bot.api.setMyCommands(adminCommandsFor('ru'), {
      scope: { type: 'chat', chat_id: adminUserId },
      language_code: 'ru',
    })
    await bot.api.setMyCommands(adminCommandsFor('en'), {
      scope: { type: 'chat', chat_id: adminUserId },
      language_code: 'en',
    })
  } catch (error: unknown) {
    logger.warn('commands-failed', `could not set bot commands: ${messageOf(error)}`)
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function formatWallet(wallet: AccountWallet): string {
  const symbol = wallet.currency === 'USD' ? '$' : wallet.currency === 'CNY' ? '¥' : `${wallet.currency} `
  const amount = Number.parseFloat(wallet.balance)
  return `${symbol}${Number.isFinite(amount) ? amount.toFixed(2) : wallet.balance}`
}

async function getBalance(
  runtime: BotRuntime,
  locale: Locale,
  force = false,
): Promise<{ display?: string; amount?: number; currency?: string }> {
  if (runtime.account === undefined) return {}
  const cache = runtime.balanceCache
  if (!force && cache.value !== undefined && Date.now() - cache.at < 60_000) {
    return { display: cache.value, amount: cache.amount, currency: cache.currency }
  }
  try {
    const result = await runtime.account.getBalance({
      version: '@shliamb/dsh-telegram-bot/0.3.1',
      locale,
      timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
    })
    if (result === null || result.status !== 'ready') {
      cache.value = undefined
      cache.amount = undefined
      cache.currency = undefined
      cache.at = Date.now()
      return {}
    }
    const wallet = result.value.find(item => item.currency === 'USD') ?? result.value[0]
    if (wallet === undefined) {
      cache.value = undefined
      cache.amount = undefined
      cache.currency = undefined
      cache.at = Date.now()
      return {}
    }
    const amount = Number.parseFloat(wallet.balance)
    const display = formatWallet(wallet)
    cache.value = display
    cache.amount = Number.isFinite(amount) ? amount : undefined
    cache.currency = wallet.currency
    cache.at = Date.now()
    return { display, amount: cache.amount, currency: wallet.currency }
  } catch (error: unknown) {
    runtime.logger.warn('balance-failed', messageOf(error))
    return cache.value === undefined ? {} : { display: cache.value, amount: cache.amount, currency: cache.currency }
  }
}

/**
 * Read the client-facing context pressure. The projection view is the only
 * place that carries `projectedTokens`, which already accounts for compaction;
 * the token-meter facade returns the provider sample alone and therefore
 * looks stale until the next request.
 */
function readContextPressure(runtime: BotRuntime, session: unknown): ContextPressure | undefined {
  try {
    const snapshot = runtime.sessionProjections?.snapshot(session, ['contextPressure'])
    const value = asRecord(snapshot?.values['contextPressure'])
    if (value !== undefined) {
      return {
        ...(typeof value['pressureTokens'] === 'number' ? { pressureTokens: value['pressureTokens'] } : {}),
        ...(typeof value['projectedTokens'] === 'number' ? { projectedTokens: value['projectedTokens'] } : {}),
        ...(typeof value['contextWindow'] === 'number' ? { contextWindow: value['contextWindow'] } : {}),
      }
    }
  } catch (error: unknown) {
    runtime.logger.warn('context-projection-failed', messageOf(error))
  }
  return runtime.tokenMeter?.contextPressure(session)
}

async function getSessionContextLabel(runtime: BotRuntime, sessionId: string): Promise<string | undefined> {
  try {
    const result = await runtime.sessions.resolveAgent(sessionId)
    if (result.agent === undefined) return undefined
    const pressure = readContextPressure(runtime, result.agent.session)
    if (pressure === undefined) return undefined
    // Match the Web meter: `projectedTokens` is what the next request would
    // carry, so compaction is visible immediately.
    const used = pressure.projectedTokens ?? pressure.pressureTokens
    const percent = used !== undefined
      && pressure.contextWindow !== undefined
      && pressure.contextWindow > 0
      ? Math.min(100, Math.round(100 * used / pressure.contextWindow))
      : undefined
    return percent === undefined ? undefined : `${percent}%`
  } catch (error: unknown) {
    runtime.logger.warn('context-failed', messageOf(error), { sessionId })
    return undefined
  }
}

async function getContextLabel(runtime: BotRuntime, binding: ChatBinding | undefined): Promise<string | undefined> {
  if (binding?.activeSessionId === undefined) return undefined
  return getSessionContextLabel(runtime, binding.activeSessionId)
}

async function getMenuState(
  runtime: BotRuntime,
  chatId: number,
  locale: Locale,
  forceBalance = false,
): Promise<MenuState> {
  const binding = runtime.store.get(chatId)
  const [balance, context] = await Promise.all([
    getBalance(runtime, locale, forceBalance),
    getContextLabel(runtime, binding),
  ])
  return {
    binding,
    balance: balance.display,
    context,
    sound: binding?.sound !== false,
  }
}

async function maybeWarnLowBalance(
  runtime: BotRuntime,
  chatId: number,
  locale: Locale,
  silent: boolean,
): Promise<void> {
  if (runtime.account === undefined) return
  const balance = await getBalance(runtime, locale)
  if (balance.amount === undefined || balance.currency !== 'USD' || balance.amount > runtime.lowBalanceUsd) {
    runtime.lowBalanceWarnedAt.delete(chatId)
    return
  }
  const last = runtime.lowBalanceWarnedAt.get(chatId) ?? 0
  if (Date.now() - last < 6 * 60 * 60 * 1_000) return
  runtime.lowBalanceWarnedAt.set(chatId, Date.now())
  const text = `${t(locale, 'lowBalanceTitle')}: ${balance.display ?? '—'}\n${t(locale, 'lowBalanceText')}`
  await sendPlain(runtime, chatId, text, silent)
}

function compactErrorText(locale: Locale, error: unknown): string {
  switch (codeOf(error)) {
    case 'busy': return t(locale, 'compactBusy')
    case 'cancelled': return t(locale, 'compactCancelled')
    case 'changed': return t(locale, 'compactChanged')
    case 'summary': return t(locale, 'compactSummary')
    case 'commit': return t(locale, 'compactCommit')
    case 'persistence': return t(locale, 'compactPersistence')
    default: return messageOf(error)
  }
}

async function stopActive(runtime: BotRuntime, chatId: number, locale: Locale): Promise<string> {
  const binding = runtime.store.get(chatId)
  if (binding?.activeSessionId === undefined) return t(locale, 'noActiveSession')
  const result = await runtime.sessions.resolveAgent(binding.activeSessionId)
  if (result.agent === undefined) return result.error?.message ?? t(locale, 'sessionMissing')
  if (result.agent.status !== 'running') return t(locale, 'stopIdle')
  try {
    result.agent.cancel({ kind: 'user' })
    return t(locale, 'stopDone')
  } catch (error: unknown) {
    runtime.logger.error('stop-failed', messageOf(error), { chatId })
    return messageOf(error)
  }
}

function compactResultText(locale: Locale, text: string | undefined): string {
  if (text === undefined) return t(locale, 'compactDone')
  if (text.includes('No compactable history')) return t(locale, 'compactNoHistory')
  if (text.includes('active compaction, or the agent is not idle')) return t(locale, 'compactRunning')
  if (text.includes('Compaction cancelled')) return t(locale, 'compactCancelled')
  if (text.includes('history selected for compaction changed')) return t(locale, 'compactChanged')
  if (text.includes('useful summary')) return t(locale, 'compactSummary')
  if (text.includes('did not finish cleanly')) return t(locale, 'compactCommit')
  if (text.includes('could not be saved')) return t(locale, 'compactPersistence')
  const counts = /Compacted (\d+) history items \(~(\d+) tokens\)/.exec(text)
  return counts === null ? text : `${t(locale, 'compactDone')} ${counts[1]} / ~${counts[2]} ${t(locale, 'tokens')}`
}

async function runCompact(
  runtime: BotRuntime,
  chatId: number,
  locale: Locale,
  sessionId: string,
): Promise<string> {
  const result = await runtime.sessions.resolveAgent(sessionId)
  if (result.agent === undefined) return result.error?.message ?? t(locale, 'sessionMissing')
  if (result.agent.status !== 'idle') return t(locale, 'compactRunning')
  const commands = runtime.commands
  if (commands === undefined) return t(locale, 'compactUnavailable')
  try {
    // The preset that owns the session registers /compact together with its
    // isolated compaction backend; calling the command uses the same path as Web.
    const execution = await commands.execute(result.agent, '/compact', [], AbortSignal.timeout(300_000))
    if (execution === undefined) return t(locale, 'compactUnavailable')
    runtime.logger.info('compact-result', 'manual compaction finished', {
      chatId,
      sessionId,
      kind: execution.result.kind,
    })
    const summary = compactResultText(locale, execution.result.text)
    const context = await getSessionContextLabel(runtime, sessionId)
    return context === undefined ? summary : `${summary}\n${t(locale, 'context')}: ${context}`
  } catch (error: unknown) {
    runtime.logger.error('compact-failed', messageOf(error), {
      chatId,
      sessionId,
      ...(codeOf(error) === undefined ? {} : { code: codeOf(error) }),
    })
    return compactErrorText(locale, error)
  }
}

async function statusText(runtime: BotRuntime, chatId: number, locale: Locale): Promise<string> {
  const binding = runtime.store.get(chatId)
  const workspace = binding?.activeWorkspaceId === undefined ? undefined : runtime.workspaces.get(binding.activeWorkspaceId)
  const balance = await getBalance(runtime, locale, true)
  const context = await getContextLabel(runtime, binding)
  let agentStatus = '—'
  if (binding?.activeSessionId !== undefined) {
    const result = await runtime.sessions.resolveAgent(binding.activeSessionId)
    agentStatus = result.agent?.status ?? '—'
  }
  return [
    t(locale, 'statusTitle'),
    `${t(locale, 'balance')}: ${balance.display ?? '—'}`,
    `${t(locale, 'workspace')}: ${workspace?.title ?? t(locale, 'notSelected')}`,
    `${t(locale, 'session')}: ${binding?.activeSessionId?.slice(0, 8) ?? t(locale, 'notSelectedSession')}`,
    `${t(locale, 'agent')}: ${agentStatus === 'running' ? t(locale, 'running') : agentStatus === 'idle' ? t(locale, 'idle') : agentStatus}`,
    `${t(locale, 'context')}: ${context ?? '—'}`,
    binding?.sound !== false ? t(locale, 'soundOn') : t(locale, 'soundOff'),
  ].join('\n')
}

function homeOnlyView(text: string, locale: Locale): { html: string; text: string; keyboard: InlineKeyboard } {
  return {
    html: `<p>${escapeHtml(text)}</p><tg-button-row align="left"><tg-button type="callback_data" style="primary" data="menu:home">${escapeHtml(t(locale, 'home'))}</tg-button></tg-button-row>`,
    text,
    keyboard: new InlineKeyboard().text(t(locale, 'home'), 'menu:home'),
  }
}

function buildAdminView(locale: Locale): { html: string; text: string; keyboard: InlineKeyboard } {
  const html = [
    `<h2>${escapeHtml(t(locale, 'adminTitle'))}</h2>`,
    `<tg-button-row align="left"><tg-button type="callback_data" style="primary" data="admin:logs">${escapeHtml(t(locale, 'adminLogs'))}</tg-button></tg-button-row>`,
    `<tg-button-row align="left"><tg-button type="callback_data" style="danger" data="admin:restart">${escapeHtml(t(locale, 'adminRestart'))}</tg-button></tg-button-row>`,
    `<tg-button-row align="left"><tg-button type="callback_data" style="link" data="menu:home">${escapeHtml(t(locale, 'home'))}</tg-button></tg-button-row>`,
  ].join('\n')
  const text = [t(locale, 'adminTitle'), t(locale, 'adminLogs'), t(locale, 'adminRestart')].join('\n')
  const keyboard = new InlineKeyboard()
    .text(t(locale, 'adminLogs'), 'admin:logs').row()
    .text(t(locale, 'adminRestart'), 'admin:restart').row()
    .text(t(locale, 'home'), 'menu:home')
  return { html, text, keyboard }
}

function buildRestartView(locale: Locale): { html: string; text: string; keyboard: InlineKeyboard } {
  const html = [
    `<h2>${escapeHtml(t(locale, 'restartConfirmTitle'))}</h2>`,
    `<p>${escapeHtml(t(locale, 'restartConfirmText'))}</p>`,
    `<tg-button-row align="left"><tg-button type="callback_data" style="danger" data="admin:restart:yes">${escapeHtml(t(locale, 'restartYes'))}</tg-button><tg-button type="callback_data" style="link" data="admin:home">${escapeHtml(t(locale, 'back'))}</tg-button></tg-button-row>`,
  ].join('\n')
  const text = [t(locale, 'restartConfirmTitle'), t(locale, 'restartConfirmText')].join('\n')
  const keyboard = new InlineKeyboard()
    .text(t(locale, 'restartYes'), 'admin:restart:yes')
    .text(t(locale, 'back'), 'admin:home')
  return { html, text, keyboard }
}

async function sendLogs(grammyCtx: Context, locale: Locale, logger: PluginLogger): Promise<void> {
  const text = logger.tail(500)
  if (text.length === 0) {
    await grammyCtx.reply(t(locale, 'logsEmpty')).catch(() => undefined)
    return
  }
  const stamp = new Date().toISOString().replaceAll(':', '-')
  try {
    await grammyCtx.replyWithDocument(new InputFile(Buffer.from(`${text}\n`, 'utf8'), `telegram-bot-${stamp}.log`))
  } catch (error: unknown) {
    logger.error('logs-failed', messageOf(error))
    await grammyCtx.reply(t(locale, 'logsFailed')).catch(() => undefined)
  }
}

function restartHarness(logger: PluginLogger): boolean {
  try {
    const restartLog = logger.path.replace(/telegram-bot\.log$/, 'harness-restart.log')
    const fd = openSync(restartLog, 'a', 0o600)
    // Re-enter through pnpm, exactly like the original `pnpm dsh web` launch.
    // Running the raw Node entry skips pnpm's module-resolution setup and can
    // load a different @deepseek-ai/cordis copy.
    const pnpm = process.env.npm_execpath
    const command = pnpm === undefined
      ? ['pnpm', 'dsh', 'web', '--no-open']
      : /\.(?:mjs|cjs|js)$/.test(pnpm)
        ? [process.execPath, pnpm, 'dsh', 'web', '--no-open']
        : [pnpm, 'dsh', 'web', '--no-open']
    const child = spawn(
      '/bin/bash',
      ['-c', 'sleep 2; exec "$@"', 'dsh-restart', ...command],
      {
        cwd: process.cwd(),
        env: process.env,
        detached: true,
        stdio: ['ignore', fd, fd],
      },
    )
    child.unref()
    logger.warn('restart', 'restarting the Harness process', {
      pid: process.pid,
      ...(child.pid === undefined ? {} : { childPid: child.pid }),
    })
    setTimeout(() => process.exit(0), 1_000)
    return true
  } catch (error: unknown) {
    logger.error('restart-failed', messageOf(error))
    return false
  }
}

function buildApprovalView(
  request: ApprovalRequest,
  token: string,
  locale: Locale,
): { html: string; text: string; keyboard: InlineKeyboard } {
  const reason = request.reason === undefined ? '' : `<p>${escapeHtml(request.reason)}</p>`
  const html = [
    `<h2>${escapeHtml(t(locale, 'approvalTitle'))}</h2>`,
    `<p><b>${escapeHtml(t(locale, 'tool'))}:</b> ${escapeHtml(request.toolName)}</p>`,
    reason,
    `<tg-button-row align="left"><tg-button type="callback_data" style="success" data="ap:${token}:a">${escapeHtml(t(locale, 'approvalAllow'))}</tg-button><tg-button type="callback_data" style="danger" data="ap:${token}:r">${escapeHtml(t(locale, 'approvalDeny'))}</tg-button></tg-button-row>`,
  ].join('\n')
  const text = [
    t(locale, 'approvalTitle'),
    `${t(locale, 'tool')}: ${request.toolName}`,
    ...(request.reason === undefined ? [] : [request.reason]),
  ].join('\n')
  const keyboard = new InlineKeyboard()
    .text(t(locale, 'approvalAllow'), `ap:${token}:a`)
    .text(t(locale, 'approvalDeny'), `ap:${token}:r`)
  return { html, text, keyboard }
}

function questionOptionLabel(option: AskQuestionOption, selected: boolean): string {
  return truncate(`${selected ? '✓ ' : ''}${option.label}`, 60)
}

function buildQuestionView(
  pending: PendingQuestion,
  locale: Locale,
): { html: string; text: string; keyboard: InlineKeyboard } {
  const question = pending.question
  const counter = pending.questionTotal > 1 ? ` ${pending.questionIndex + 1}/${pending.questionTotal}` : ''
  const html: string[] = [`<h2>${escapeHtml(t(locale, 'questionTitle'))}${counter}</h2>`]
  const text: string[] = [`${t(locale, 'questionTitle')}${counter}`]
  if (question.header !== undefined && question.header.length > 0) {
    html.push(`<h3>${escapeHtml(question.header)}</h3>`)
    text.push('', question.header)
  }
  html.push(`<p>${escapeHtml(question.question)}</p>`)
  text.push('', question.question)
  if (question.detail !== undefined && question.detail.length > 0) {
    html.push(`<p>${escapeHtml(question.detail)}</p>`)
    text.push(question.detail)
  }
  const options = question.options ?? []
  const hint = pending.awaitingText
    ? t(locale, 'questionCustomPrompt')
    : options.length === 0
      ? t(locale, 'questionTextOnly')
      : pending.multi
        ? t(locale, 'questionMultiHint')
        : t(locale, 'questionHint')
  html.push(`<p><i>${escapeHtml(hint)}</i></p>`)
  text.push('', hint)

  const keyboard = new InlineKeyboard()
  const optionButtons: string[] = []
  options.forEach((option, index) => {
    const selected = pending.selected.has(option.label)
    const label = questionOptionLabel(option, selected)
    const data = `q:${pending.token}:o:${index}`
    keyboard.text(label, data).row()
    optionButtons.push(`<tg-button type="callback_data" style="${selected ? 'success' : 'primary'}" data="${data}">${escapeHtml(label)}</tg-button>`)
  })
  for (let index = 0; index < optionButtons.length; index += 2) {
    html.push(`<tg-button-row align="left">${optionButtons.slice(index, index + 2).join('')}</tg-button-row>`)
  }

  const extraButtons: string[] = []
  if (pending.multi && options.length > 0) {
    const data = `q:${pending.token}:d`
    keyboard.text(t(locale, 'questionDone'), data)
    extraButtons.push(`<tg-button type="callback_data" style="success" data="${data}">${escapeHtml(t(locale, 'questionDone'))}</tg-button>`)
  }
  if (options.length > 0) {
    const data = `q:${pending.token}:c`
    keyboard.text(t(locale, 'questionCustom'), data)
    extraButtons.push(`<tg-button type="callback_data" style="primary" data="${data}">${escapeHtml(t(locale, 'questionCustom'))}</tg-button>`)
  }
  const skipData = `q:${pending.token}:s`
  keyboard.text(t(locale, 'questionSkip'), skipData)
  extraButtons.push(`<tg-button type="callback_data" style="link" data="${skipData}">${escapeHtml(t(locale, 'questionSkip'))}</tg-button>`)
  if (extraButtons.length > 0) html.push(`<tg-button-row align="left">${extraButtons.join('')}</tg-button-row>`)

  return { html: html.join('\n'), text: text.join('\n'), keyboard }
}

function buildQuestionResultView(
  question: AskQuestionItem,
  answer: AskQuestionAnswerItem,
  outcome: QuestionOutcome,
  locale: Locale,
): { html: string; text: string; keyboard: InlineKeyboard } {
  const label = outcome === 'answered'
    ? t(locale, 'questionAnswered')
    : outcome === 'skipped'
      ? t(locale, 'questionSkipped')
      : outcome === 'timeout'
        ? t(locale, 'questionTimeout')
        : t(locale, 'questionCancelled')
  const detailParts = [...answer.selected]
  if (answer.custom !== undefined && answer.custom.length > 0) detailParts.push(answer.custom)
  const detail = detailParts.join(' · ')
  const html: string[] = [`<p><b>${escapeHtml(label)}</b></p>`, `<p>${escapeHtml(question.question)}</p>`]
  const text: string[] = [label, question.question]
  if (detail.length > 0) {
    html.push(`<p>${escapeHtml(detail)}</p>`)
    text.push(detail)
  }
  return { html: html.join('\n'), text: text.join('\n'), keyboard: new InlineKeyboard() }
}

async function handleApproval(
  runtime: BotRuntime,
  request: ApprovalRequest,
  next: () => Promise<ApprovalOutcome>,
): Promise<ApprovalOutcome> {
  if (request.signal?.aborted === true) return 'cancelled'
  const sessionId = request.agent.session.id
  const target = answerTargetForSession(runtime, sessionId)
  if (target === undefined) {
    runtime.logger.info('approval-delegated', 'session is not bound to a Telegram chat', {
      sessionId,
      toolName: request.toolName,
      reason: 'unbound',
    })
    const answer = next()
    scheduleWebWaitingNotice(runtime, undefined, sessionId, 'approval', answer, request.toolName)
    return answer
  }
  const { chatId, binding, active } = target
  const locale = binding?.locale ?? 'ru'
  if (!active) {
    runtime.logger.info('approval-delegated', 'session is not active in Telegram', {
      chatId,
      sessionId,
      toolName: request.toolName,
      reason: 'not-active',
    })
    const answer = next()
    scheduleWebWaitingNotice(runtime, target, sessionId, 'approval', answer, request.toolName)
    return answer
  }
  runtime.logger.info('approval-claimed', 'approval claimed for Telegram', {
    chatId,
    sessionId,
    toolName: request.toolName,
  })
  const token = randomUUID().slice(0, 8)
  const messageId = await sendRich(runtime, chatId, buildApprovalView(request, token, locale), binding?.sound === false)
  if (messageId === undefined) {
    runtime.logger.info('approval-delegated', 'could not send approval to Telegram', {
      chatId,
      sessionId,
      reason: 'send-failed',
    })
    return next()
  }

  return await new Promise<ApprovalOutcome>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout>
    const finish = (outcome: ApprovalOutcome): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      runtime.pendingApprovals.delete(token)
      if (runtime.pendingApprovalChats.get(chatId) === token) runtime.pendingApprovalChats.delete(chatId)
      resolve(outcome)
    }
    timer = setTimeout(() => {
      if (settled) return
      const timeout = homeOnlyView(t(locale, 'approvalTimeout'), locale)
      void editRich(runtime, chatId, messageId, timeout)
      finish('unavailable')
    }, 10 * 60 * 1_000)
    runtime.pendingApprovals.set(token, { chatId, messageId, locale, finish })
    runtime.pendingApprovalChats.set(chatId, token)
    request.signal?.addEventListener('abort', () => {
      runtime.pendingApprovals.get(token)?.finish('cancelled')
    }, { once: true })
  })
}

async function askQuestion(
  runtime: BotRuntime,
  chatId: number,
  sessionId: string,
  locale: Locale,
  question: AskQuestionItem,
  questionIndex: number,
  questionTotal: number,
  silent: boolean,
  signal: AbortSignal | undefined,
  deadline: number,
): Promise<AskQuestionAnswerItem | undefined> {
  const skip = (): AskQuestionAnswerItem => ({ id: question.id, selected: [] })
  const isAborted = (): boolean => signal?.aborted === true
  if (isAborted() || Date.now() >= deadline) return skip()

  // A chat has one visible question. A question for another parallel Session
  // waits for the visible one instead of cancelling it; text and callbacks
  // always belong to the question currently on screen.
  const previousToken = runtime.pendingQuestionChats.get(chatId)
  const previous = previousToken === undefined ? undefined : runtime.pendingQuestions.get(previousToken)
  if (previous !== undefined) {
    runtime.logger.info('question-queued', 'waiting for the visible question to close', {
      chatId,
      sessionId,
      questionId: question.id,
      previousSessionId: previous.sessionId,
    })
    await previous.done
  } else if (previousToken !== undefined) {
    runtime.pendingQuestionChats.delete(chatId)
  }
  if (isAborted() || Date.now() >= deadline) return skip()

  const token = randomUUID().slice(0, 8)
  let finishStep: ((answer: AskQuestionAnswerItem, outcome: QuestionOutcome) => void) | undefined
  let markDone: () => void = () => {}
  const done = new Promise<void>(resolve => { markDone = resolve })
  const pending: PendingQuestion = {
    token,
    question,
    questionIndex,
    questionTotal,
    chatId,
    sessionId,
    locale,
    multi: question.multiSelect === true,
    selected: new Set<string>(),
    messageId: 0,
    awaitingText: false,
    finish: (answer, outcome) => finishStep?.(answer, outcome),
    done,
  }
  const messageId = await sendRich(runtime, chatId, buildQuestionView(pending, locale), silent)
  if (messageId === undefined) {
    runtime.logger.error('question-send-failed', 'could not send a question to Telegram', {
      chatId,
      sessionId,
      questionId: question.id,
    })
    return undefined
  }
  pending.messageId = messageId
  runtime.pendingQuestions.set(token, pending)
  runtime.pendingQuestionChats.set(chatId, token)

  const answerPromise = new Promise<AskQuestionAnswerItem>(resolve => {
    let settled = false
    let timer: ReturnType<typeof setTimeout>
    const finish = (answer: AskQuestionAnswerItem, outcome: QuestionOutcome): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      runtime.pendingQuestions.delete(token)
      if (runtime.pendingQuestionChats.get(chatId) === token) runtime.pendingQuestionChats.delete(chatId)
      const result = buildQuestionResultView(question, answer, outcome, locale)
      void (async () => {
        await editRich(runtime, chatId, messageId, result)
      })()
      runtime.logger.info('question-closed', 'agent question closed', {
        chatId,
        sessionId,
        questionId: question.id,
        outcome,
      })
      markDone()
      resolve(answer)
    }
    finishStep = finish
    timer = setTimeout(() => finish(skip(), 'timeout'), Math.max(0, deadline - Date.now()))
    signal?.addEventListener('abort', () => finish(skip(), 'cancelled'), { once: true })
    if (isAborted()) finish(skip(), 'cancelled')
  })

  if (runtime.progress.has(sessionId)) {
    void editProgress(runtime, sessionId, t(locale, 'questionWaiting'), false)
  }
  runtime.logger.info('question-shown', 'agent question sent to Telegram', {
    chatId,
    sessionId,
    questionId: question.id,
    index: questionIndex,
    total: questionTotal,
    multi: pending.multi,
  })

  return await answerPromise
}

async function handleQuestion(
  runtime: BotRuntime,
  request: AskQuestionRequest,
  next: () => Promise<AskQuestionAnswer>,
): Promise<AskQuestionAnswer> {
  if (request.agent === undefined) {
    runtime.logger.info('question-delegated', 'question has no owning agent', { reason: 'no-agent' })
    return next()
  }
  if (request.questions.length === 0) return next()
  const aborted = (): boolean => request.signal?.aborted === true
  const skippedAll = (): AskQuestionAnswer => ({
    answers: request.questions.map(question => ({ id: question.id, selected: [] })),
  })
  if (aborted()) return skippedAll()
  const sessionId = request.agent.session.id
  const target = answerTargetForSession(runtime, sessionId)
  if (target === undefined) {
    runtime.logger.info('question-delegated', 'session is not bound to a Telegram chat', {
      sessionId,
      reason: 'unbound',
    })
    const answer = next()
    scheduleWebWaitingNotice(runtime, undefined, sessionId, 'question', answer)
    return answer
  }
  const { chatId, binding, active } = target
  const locale = binding?.locale ?? 'ru'
  const silent = binding?.sound === false
  if (!active) {
    runtime.logger.info('question-delegated', 'session is not active in Telegram', {
      chatId,
      sessionId,
      reason: 'not-active',
      questions: request.questions.length,
    })
    const answer = next()
    scheduleWebWaitingNotice(runtime, target, sessionId, 'question', answer)
    return answer
  }
  runtime.logger.info('question-claimed', 'question claimed for Telegram', {
    chatId,
    sessionId,
    questions: request.questions.length,
  })

  // Serialize whole question batches per chat. A second Session can ask while
  // the first batch is between questions; let it wait for the visible batch
  // instead of overtaking or cancelling it.
  const previousBatch = runtime.questionQueues.get(chatId)
  if (previousBatch !== undefined) {
    runtime.logger.info('question-batch-queued', 'waiting for the visible question batch', {
      chatId,
      sessionId,
    })
    await previousBatch
    if (aborted()) return skippedAll()
  }

  let releaseBatch: () => void = () => {}
  const batch = new Promise<void>(resolve => { releaseBatch = resolve })
  runtime.questionQueues.set(chatId, batch)
  try {
    const deadline = Date.now() + 10 * 60 * 1_000
    const answers: AskQuestionAnswerItem[] = []
    for (let index = 0; index < request.questions.length; index += 1) {
      const question = request.questions[index]!
      if (aborted() || Date.now() >= deadline) {
        answers.push({ id: question.id, selected: [] })
        continue
      }
      try {
        const item = await askQuestion(runtime, chatId, sessionId, locale, question, index, request.questions.length, silent, request.signal, deadline)
        if (item === undefined) {
          if (answers.length === 0) {
            runtime.logger.info('question-delegated', 'could not send question to Telegram', {
              chatId,
              sessionId,
              reason: 'send-failed',
            })
            return next()
          }
          answers.push({ id: question.id, selected: [] })
        } else {
          answers.push(item)
        }
      } catch (error: unknown) {
        runtime.logger.error('question-failed', messageOf(error), {
          chatId,
          sessionId,
          questionId: question.id,
        })
        answers.push({ id: question.id, selected: [] })
      }
    }
    return { answers }
  } finally {
    releaseBatch()
    if (runtime.questionQueues.get(chatId) === batch) runtime.questionQueues.delete(chatId)
  }
}

function answerQuestionWithText(runtime: BotRuntime, pending: PendingQuestion, text: string): void {
  const selected = pending.multi ? [...pending.selected] : []
  runtime.logger.info('question-answered', 'agent question answered with text', {
    chatId: pending.chatId,
    sessionId: pending.sessionId,
    questionId: pending.question.id,
    customLength: text.length,
    selectedCount: selected.length,
  })
  pending.finish({ id: pending.question.id, selected, custom: text }, 'answered')
}

function buildWorkspaceView(
  workspaces: readonly Workspace[],
  binding: ChatBinding | undefined,
  locale: Locale,
): { text: string; keyboard: InlineKeyboard } {
  const list = workspaces.slice(0, 10)
  const keyboard = new InlineKeyboard()
  for (const workspace of list) {
    const mark = binding?.activeWorkspaceId === workspace.id ? '✓ ' : ''
    keyboard.text(`${mark}${truncate(workspace.title, 38)}`, `ws:${workspace.id}`).row()
  }
  keyboard.text(t(locale, 'refresh'), 'menu:refresh').row()
  keyboard.text(t(locale, 'home'), 'menu:home')
  const active = list.find(workspace => workspace.id === binding?.activeWorkspaceId)
  const lines = [
    `${t(locale, 'workspacesCount')}: ${workspaces.length}`,
    ...(active === undefined ? [t(locale, 'choose')] : [`${t(locale, 'active')}: ${active.title}`]),
    '',
    t(locale, 'write'),
  ]
  return { text: lines.join('\n'), keyboard }
}

async function sendWorkspaceView(
  grammyCtx: Context,
  workspaces: readonly Workspace[],
  store: BindingStore,
  locale: Locale,
): Promise<void> {
  const chatId = grammyCtx.chat?.id
  if (chatId === undefined) return
  const view = buildWorkspaceView(workspaces, store.get(chatId), locale)
  await grammyCtx.reply(view.text, { reply_markup: view.keyboard })
}

function buildMainMenu(
  workspaces: readonly Workspace[],
  state: MenuState,
  locale: Locale,
): { html: string; text: string; keyboard: InlineKeyboard } {
  const binding = state.binding
  const active = workspaces.find(workspace => workspace.id === binding?.activeWorkspaceId)
  const hasWorkspace = active !== undefined
  const hasSession = binding?.activeSessionId !== undefined
  const balance = state.balance ?? '—'
  const context = state.context ?? '—'
  const workspaceLabel = active?.title ?? t(locale, 'notSelected')
  const sessionLabel = hasSession
    ? `${t(locale, 'session')} ${binding!.activeSessionId!.slice(0, 8)}`
    : t(locale, 'notSelectedSession')
  const soundLabel = state.sound ? t(locale, 'soundOn') : t(locale, 'soundOff')
  const compactLabel = `${t(locale, 'compact')}${state.context === undefined ? '' : ` — ${state.context}`}`

  const button = (label: string, data: string, style: string, enabled: boolean): string => enabled
    ? `<tg-button type="callback_data" style="${style}" data="${data}">${escapeHtml(label)}</tg-button>`
    : `<tg-button type="disabled" style="${style}">${escapeHtml(label)}</tg-button>`

  const html = [
    `<h1>${escapeHtml(balance)}</h1>`,
    `<p><b>${escapeHtml(t(locale, 'workspace'))}:</b> ${escapeHtml(workspaceLabel)}</p>`,
    `<p><b>${escapeHtml(t(locale, 'session'))}:</b> ${escapeHtml(sessionLabel)}</p>`,
    `<p><b>${escapeHtml(t(locale, 'context'))}:</b> ${escapeHtml(context)}</p>`,
    `<tg-button-row align="left">${button(t(locale, 'workspaces'), 'menu:workspaces', 'primary', true)}${button(t(locale, 'sessions'), 'menu:sessions', 'primary', hasWorkspace)}</tg-button-row>`,
    `<tg-button-row align="left">${button(t(locale, 'newSession'), 'new', 'success', true)}${button(compactLabel, 'menu:compact', 'danger', hasSession)}</tg-button-row>`,
    `<tg-button-row align="left">${button(soundLabel, 'menu:sound', state.sound ? 'success' : 'link', true)}${button(t(locale, 'stop'), 'menu:stop', 'danger', hasSession)}</tg-button-row>`,
  ].join('\n')

  const text = [
    balance,
    `${t(locale, 'workspace')}: ${workspaceLabel}`,
    `${t(locale, 'session')}: ${sessionLabel}`,
    `${t(locale, 'context')}: ${context}`,
    '',
  ].join('\n')

  const keyboard = new InlineKeyboard()
    .text(t(locale, 'workspaces'), 'menu:workspaces')
    .text(t(locale, 'sessions'), 'menu:sessions').row()
    .text(t(locale, 'newSession'), 'new')
    .text(compactLabel, 'menu:compact').row()
    .text(soundLabel, 'menu:sound')
    .text(t(locale, 'stop'), 'menu:stop')

  return { html, text, keyboard }
}

async function sendRich(
  runtime: BotRuntime,
  chatId: number,
  view: { html: string; text: string; keyboard: InlineKeyboard },
  silent = false,
): Promise<number | undefined> {
  if (runtime.rich) {
    try {
      const message = await runtime.bot.api.sendRichMessage(
        chatId,
        { html: view.html },
        { disable_notification: silent },
      )
      return message.message_id
    } catch (error: unknown) {
      runtime.logger.warn('rich-send-failed', messageOf(error), { chatId })
    }
  }
  try {
    const message = await runtime.bot.api.sendMessage(chatId, view.text, {
      reply_markup: view.keyboard,
      disable_notification: silent,
    })
    return message.message_id
  } catch (error: unknown) {
    runtime.logger.error('send-failed', messageOf(error), { chatId })
  }
  try {
    const message = await runtime.bot.api.sendMessage(chatId, view.text, { disable_notification: silent })
    return message.message_id
  } catch (error: unknown) {
    runtime.logger.error('send-failed', messageOf(error), { chatId })
    return undefined
  }
}

async function editRich(
  runtime: BotRuntime,
  chatId: number,
  messageId: number,
  view: { html: string; text: string; keyboard: InlineKeyboard },
): Promise<void> {
  if (runtime.rich) {
    try {
      await runtime.bot.api.editMessageText(chatId, messageId, { html: view.html })
      return
    } catch (error: unknown) {
      runtime.logger.warn('rich-edit-failed', messageOf(error), { chatId })
    }
  }
  try {
    await runtime.bot.api.editMessageText(chatId, messageId, view.text, { reply_markup: view.keyboard })
    return
  } catch (error: unknown) {
    runtime.logger.warn('menu-edit-failed', messageOf(error), { chatId })
  }
  await sendRich(runtime, chatId, view)
}

async function sendPlain(runtime: BotRuntime, chatId: number, text: string, silent = false): Promise<void> {
  try {
    await runtime.bot.api.sendMessage(chatId, text, { disable_notification: silent })
  } catch (error: unknown) {
    runtime.logger.error('send-failed', messageOf(error), { chatId })
  }
}

async function sendMainMenu(
  runtime: BotRuntime,
  chatId: number,
  locale: Locale,
  editMessageId?: number,
  forceBalance = false,
): Promise<void> {
  const state = await getMenuState(runtime, chatId, locale, forceBalance)
  const view = buildMainMenu(runtime.workspaces.list(), state, locale)
  if (editMessageId !== undefined) await editRich(runtime, chatId, editMessageId, view)
  else await sendRich(runtime, chatId, view)
}

async function sendBootGreeting(runtime: BotRuntime): Promise<void> {
  // The greeting marks a fresh Host start, not an HMR reload of this plugin.
  if (process.uptime() > 180) return
  const adminUserId = runtime.adminUserId
  if (adminUserId === undefined) return
  const binding = runtime.store.get(adminUserId)
  const locale = binding?.locale ?? 'ru'
  const view = {
    html: [
      `<h2>${escapeHtml(t(locale, 'onlineTitle'))}</h2>`,
      `<p>${escapeHtml(t(locale, 'onlineText'))}</p>`,
      `<tg-button-row align="left"><tg-button type="callback_data" style="primary" data="menu:home">${escapeHtml(t(locale, 'openMenu'))}</tg-button></tg-button-row>`,
    ].join('\n'),
    text: `${t(locale, 'onlineTitle')}\n${t(locale, 'onlineText')}`,
    keyboard: new InlineKeyboard().text(t(locale, 'openMenu'), 'menu:home'),
  }
  await sendRich(runtime, adminUserId, view, binding?.sound === false)
}

function buildStopView(locale: Locale): { html: string; text: string; keyboard: InlineKeyboard } {
  const html = [
    `<h2>${escapeHtml(t(locale, 'stopConfirmTitle'))}</h2>`,
    `<p>${escapeHtml(t(locale, 'stopConfirmText'))}</p>`,
    `<tg-button-row align="left"><tg-button type="callback_data" style="danger" data="stop:yes">${escapeHtml(t(locale, 'stopYes'))}</tg-button><tg-button type="callback_data" style="link" data="menu:home">${escapeHtml(t(locale, 'back'))}</tg-button></tg-button-row>`,
  ].join('\n')
  const text = [t(locale, 'stopConfirmTitle'), t(locale, 'stopConfirmText')].join('\n')
  const keyboard = new InlineKeyboard()
    .text(t(locale, 'stopYes'), 'stop:yes')
    .text(t(locale, 'back'), 'menu:home')
  return { html, text, keyboard }
}

function buildCompactView(
  state: MenuState,
  locale: Locale,
): { html: string; text: string; keyboard: InlineKeyboard } {
  const context = state.context ?? '—'
  const html = [
    `<h2>${escapeHtml(t(locale, 'compactHistory'))}</h2>`,
    `<p><b>${escapeHtml(t(locale, 'context'))}:</b> ${escapeHtml(context)}</p>`,
    `<p>${escapeHtml(t(locale, 'compactConfirm'))}</p>`,
    `<tg-button-row align="left"><tg-button type="callback_data" style="danger" data="compact:yes">${escapeHtml(t(locale, 'compact'))}</tg-button><tg-button type="callback_data" style="link" data="menu:home">${escapeHtml(t(locale, 'back'))}</tg-button></tg-button-row>`,
  ].join('\n')
  const text = [
    t(locale, 'compactHistory'),
    `${t(locale, 'context')}: ${context}`,
    t(locale, 'compactConfirm'),
  ].join('\n')
  const keyboard = new InlineKeyboard().text(t(locale, 'compact'), 'compact:yes').text(t(locale, 'back'), 'menu:home')
  return { html, text, keyboard }
}

function buildCompactWaitingView(locale: Locale): { html: string; text: string; keyboard: InlineKeyboard } {
  const text = t(locale, 'compactWorking')
  return {
    html: `<p>${escapeHtml(text).replaceAll('\n', '<br>')}</p>`,
    text,
    keyboard: new InlineKeyboard(),
  }
}

function buildCompactResultView(text: string, locale: Locale): { html: string; text: string; keyboard: InlineKeyboard } {
  return {
    html: [
      `<h2>${escapeHtml(t(locale, 'compactResultTitle'))}</h2>`,
      `<p>${escapeHtml(text).replaceAll('\n', '<br>')}</p>`,
      `<tg-button-row align="left"><tg-button type="callback_data" style="primary" data="menu:home">${escapeHtml(t(locale, 'home'))}</tg-button></tg-button-row>`,
    ].join('\n'),
    text,
    keyboard: new InlineKeyboard().text(t(locale, 'home'), 'menu:home'),
  }
}

function sessionTitle(session: SessionSummary, locale: Locale): string {
  if (session.blank) return t(locale, 'newSessionTitle')
  const title = session.projections?.values?.title
  if (typeof title === 'string' && title.trim().length > 0) return truncate(title.trim(), 48)
  return `${t(locale, 'session')} ${session.sessionId.slice(0, 8)}`
}

async function listSessions(runtime: BotRuntime, workspace: Workspace): Promise<SessionSummary[]> {
  const archived = new Set(runtime.workspaces.archivedSessionIds)
  const fallback = (): SessionSummary[] => workspace.sessionIds
    .filter(id => !archived.has(id))
    .map(id => ({ sessionId: id, updatedAt: 0, running: false, blank: false }))
  try {
    const value = await runtime.sessions.list({}, AbortSignal.timeout(10_000))
    const items = value.items
      .filter(item => item.origin !== 'subagent' && !archived.has(item.sessionId) && workspace.sessionIds.includes(item.sessionId))
      .sort((a, b) => b.updatedAt - a.updatedAt)
    return items.length > 0 ? items : fallback()
  } catch (error: unknown) {
    runtime.logger.warn('session-list-failed', messageOf(error), { workspaceId: workspace.id })
    return fallback()
  }
}

function visibleSessions(sessions: readonly SessionSummary[]): SessionSummary[] {
  // A blank Session is a draft, not a choice: "new session" is an action.
  return sessions.filter(session => !session.blank)
}

function buildSessionsView(
  workspace: Workspace,
  sessions: readonly SessionSummary[],
  locale: Locale,
  activeSessionId?: string,
): { text: string; keyboard: InlineKeyboard } {
  const visible = visibleSessions(sessions)
  const keyboard = new InlineKeyboard()
  for (const session of visible.slice(0, 8)) {
    const mark = session.running ? '🟢' : '⚪'
    const current = session.sessionId === activeSessionId ? '✅ ' : ''
    keyboard.text(`${current}${mark} ${truncate(sessionTitle(session, locale), 34)}`, `s:${session.sessionId}`).row()
  }
  keyboard.text(t(locale, 'newSession'), 'new').row()
  keyboard.text(t(locale, 'backToWorkspaces'), 'menu:workspaces')
  const lines = [workspace.title, visible.length === 0 ? t(locale, 'noSessions') : t(locale, 'selectSession')]
  if (visible.length > 0) lines.push('', t(locale, 'sessionLegend'))
  return {
    text: lines.join('\n'),
    keyboard,
  }
}

function buildOpenedView(
  workspace: Workspace,
  title: string,
  locale: Locale,
): { text: string; keyboard: InlineKeyboard } {
  const keyboard = new InlineKeyboard()
    .text(t(locale, 'sessions'), 'menu:sessions').row()
    .text(t(locale, 'newSession'), 'new').row()
    .text(t(locale, 'backToWorkspaces'), 'menu:workspaces')
  return {
    text: `${t(locale, 'opened')}: ${workspace.title}\n${title}\n\n${t(locale, 'write')}`,
    keyboard,
  }
}

async function downloadTelegramFile(
  runtime: BotRuntime,
  fileId: string,
  signal: AbortSignal,
): Promise<Uint8Array> {
  // grammY's bundled AbortSignal type differs from the Node global one, so
  // getFile runs without a signal and the download below owns the timeout.
  const file = await runtime.bot.api.getFile(fileId)
  if (file.file_path === undefined || file.file_path.length === 0) {
    throw new Error('Telegram returned no file path')
  }
  const url = `${runtime.apiRoot}/file/bot${runtime.bot.api.token}/${file.file_path}`
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`Telegram file download failed: HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

/**
 * Turn Telegram media into Host prompt parts. Files go through the Session's
 * upload receipts, so the Host owns storage, limits, and the read-only path
 * the agent receives. Images that the Host cannot accept fall back to files.
 */
async function preparePromptContent(
  runtime: BotRuntime,
  sessionId: string,
  prompt: PendingPrompt,
  locale: Locale,
): Promise<PromptContentPart[]> {
  const content: PromptContentPart[] = []
  if (prompt.text.trim().length > 0) content.push({ type: 'text', text: prompt.text })
  const files = prompt.files ?? []
  if (files.length === 0) return content
  const uploads = runtime.fileUploads
  if (uploads === undefined) throw new Error(t(locale, 'filesUnavailable'))
  for (const file of files) {
    if (file.size !== undefined && file.size > TELEGRAM_DOWNLOAD_LIMIT) {
      runtime.logger.warn('file-too-large', 'Telegram file exceeds the download limit', {
        sessionId,
        name: file.name,
        bytes: file.size,
      })
      throw new Error(t(locale, 'fileTooLarge'))
    }
    let data: Uint8Array
    try {
      data = await downloadTelegramFile(runtime, file.fileId, AbortSignal.timeout(60_000))
    } catch (error: unknown) {
      runtime.logger.error('file-download-failed', messageOf(error), { sessionId, name: file.name })
      throw new Error(t(locale, 'fileReceiveFailed'))
    }
    let receiptId: string | undefined
    try {
      if (file.kind === 'image' && file.mediaType !== undefined) {
        try {
          const uploaded = await uploads.uploadImageStream({
            sessionId,
            data: singleChunk(data),
            mediaType: file.mediaType,
            name: file.name,
            signal: AbortSignal.timeout(60_000),
          })
          receiptId = uploaded.receiptId
        } catch (error: unknown) {
          // HEIC and other unsupported images are still delivered as files.
          runtime.logger.warn('image-upload-failed', messageOf(error), { sessionId, name: file.name })
        }
      }
      if (receiptId === undefined) {
        const uploaded = await uploads.uploadStream({
          sessionId,
          data: singleChunk(data),
          name: file.name,
          signal: AbortSignal.timeout(60_000),
        })
        receiptId = uploaded.receiptId
      }
    } catch (error: unknown) {
      runtime.logger.error('file-upload-failed', messageOf(error), { sessionId, name: file.name })
      throw new Error(t(locale, 'fileUploadFailed'))
    }
    content.push({ type: 'file', receiptId })
  }
  return content
}

async function submitPrompt(
  runtime: BotRuntime,
  chatId: number,
  sessionId: string,
  prompt: PendingPrompt,
  locale: Locale,
): Promise<void> {
  runtime.sessionChats.set(sessionId, chatId)
  runtime.logger.info('session-tracked', 'session routed to chat', { chatId, sessionId })
  await ensureProgress(runtime, chatId, sessionId, t(locale, 'thinking'))
  const requestId = `telegram:${chatId}:${prompt.messageId}`
  try {
    const content = await preparePromptContent(runtime, sessionId, prompt, locale)
    await runtime.sessions.prompt(
      { requestId, sessionId, mode: 'queue', content },
      AbortSignal.timeout(20_000),
    )
    runtime.logger.info('prompt-accepted', 'prompt accepted', {
      chatId,
      sessionId,
      textLength: prompt.text.length,
      files: prompt.files?.length ?? 0,
    })
  } catch (error: unknown) {
    runtime.logger.error('prompt-failed', messageOf(error), {
      chatId,
      sessionId,
      ...(codeOf(error) === undefined ? {} : { code: codeOf(error) }),
    })
    const line = `⚠️ ${errorText(locale, error)}`
    if (runtime.progress.has(sessionId)) await editProgress(runtime, sessionId, line, true)
    else await runtime.bot.api.sendMessage(chatId, line).catch(() => undefined)
    clearProgress(runtime, sessionId)
    runtime.sessionChats.delete(sessionId)
  }
}

async function activateSession(
  runtime: BotRuntime,
  chatId: number,
  userId: number,
  workspace: Workspace,
  sessionId: string,
  title: string,
  locale: Locale,
  prompt?: PendingPrompt,
): Promise<{ text: string; keyboard: InlineKeyboard }> {
  await runtime.store.set({
    chatId: String(chatId),
    userId,
    activeWorkspaceId: workspace.id,
    activeSessionId: sessionId,
    locale,
    updatedAt: Date.now(),
  })
  runtime.pendingPrompt.delete(chatId)
  const view = buildOpenedView(workspace, title, locale)
  if (prompt !== undefined) await submitPrompt(runtime, chatId, sessionId, prompt, locale)
  return view
}

async function chooseWorkspace(
  runtime: BotRuntime,
  chatId: number,
  userId: number,
  workspace: Workspace,
  locale: Locale,
): Promise<{ view: { text: string; keyboard: InlineKeyboard }; openedSessionId?: string }> {
  const sessions = await listSessions(runtime, workspace)
  const visible = visibleSessions(sessions)
  const only = visible.length === 1 ? visible[0]! : visible.length === 0 && sessions.length === 1 ? sessions[0]! : undefined
  if (only !== undefined) {
    return {
      view: await activateSession(runtime, chatId, userId, workspace, only.sessionId, sessionTitle(only, locale), locale),
      openedSessionId: only.sessionId,
    }
  }
  await runtime.store.set({
    chatId: String(chatId),
    userId,
    activeWorkspaceId: workspace.id,
    locale,
    updatedAt: Date.now(),
  })
  runtime.pendingPrompt.delete(chatId)
  return { view: buildSessionsView(workspace, sessions, locale) }
}

async function createSessionForWorkspace(
  runtime: BotRuntime,
  chatId: number,
  userId: number,
  workspace: Workspace,
  locale: Locale,
  prompt?: PendingPrompt,
): Promise<{ text: string; keyboard: InlineKeyboard }> {
  // Reuse an existing draft instead of minting another blank Session on every
  // press of "New session". The controller falls back to a new identity when
  // the named Session is no longer reusable.
  const binding = runtime.store.get(String(chatId))
  const sessions = await listSessions(runtime, workspace)
  const draft = sessions.find(session => session.blank && session.sessionId === binding?.activeSessionId)
    ?? sessions.find(session => session.blank)
  const created = await runtime.sessions.create({
    workspaceId: workspace.id,
    ...(draft === undefined ? {} : { sessionId: draft.sessionId }),
  })
  return activateSession(
    runtime,
    chatId,
    userId,
    workspace,
    created.sessionId,
    t(locale, 'newSessionTitle'),
    locale,
    prompt,
  )
}

async function sendViewText(
  runtime: BotRuntime,
  chatId: number,
  text: string,
  keyboard: InlineKeyboard,
): Promise<void> {
  try {
    await runtime.bot.api.sendMessage(chatId, text, { reply_markup: keyboard })
  } catch (error: unknown) {
    runtime.logger.error('send-failed', messageOf(error), { chatId })
  }
}

async function sendWorkspacePicker(runtime: BotRuntime, chatId: number, locale: Locale): Promise<void> {
  const view = buildWorkspaceView(runtime.workspaces.list(), runtime.store.get(chatId), locale)
  await sendViewText(runtime, chatId, view.text, view.keyboard)
}

/**
 * Route one incoming text/file prompt to the active Session, an auto-selected
 * Session, or the Session picker. Files stay as Telegram file references until
 * a Session is chosen, because Host upload receipts are Session-scoped.
 */
async function routePrompt(
  runtime: BotRuntime,
  chatId: number,
  userId: number,
  locale: Locale,
  prompt: PendingPrompt,
): Promise<void> {
  const binding = runtime.store.get(chatId)
  const workspace = binding?.activeWorkspaceId === undefined ? undefined : runtime.workspaces.get(binding.activeWorkspaceId)
  if (workspace === undefined) {
    await sendWorkspacePicker(runtime, chatId, locale)
    return
  }
  const archived = new Set(runtime.workspaces.archivedSessionIds)
  if (
    binding?.activeSessionId !== undefined
    && workspace.sessionIds.includes(binding.activeSessionId)
    && !archived.has(binding.activeSessionId)
  ) {
    await submitPrompt(runtime, chatId, binding.activeSessionId, prompt, locale)
    return
  }
  const sessionsForWorkspace = await listSessions(runtime, workspace)
  const visibleForWorkspace = visibleSessions(sessionsForWorkspace)
  if (visibleForWorkspace.length === 0) {
    try {
      const view = await createSessionForWorkspace(runtime, chatId, userId, workspace, locale, prompt)
      await sendViewText(runtime, chatId, view.text, view.keyboard)
      runtime.logger.info('session-created', 'created a Session for the workspace', {
        chatId,
        workspaceId: workspace.id,
      })
    } catch (error: unknown) {
      runtime.logger.error('session-create-failed', messageOf(error), { chatId, workspaceId: workspace.id })
      await runtime.bot.api.sendMessage(chatId, `⚠️ ${t(locale, 'createFailed')} ${errorText(locale, error)}`).catch(() => undefined)
    }
    return
  }
  if (visibleForWorkspace.length === 1) {
    const only = visibleForWorkspace[0]!
    const view = await activateSession(
      runtime,
      chatId,
      userId,
      workspace,
      only.sessionId,
      sessionTitle(only, locale),
      locale,
      prompt,
    )
    await sendViewText(runtime, chatId, view.text, view.keyboard)
    return
  }
  runtime.pendingPrompt.set(chatId, prompt)
  const view = buildSessionsView(workspace, sessionsForWorkspace, locale, binding?.activeSessionId)
  await sendViewText(runtime, chatId, `${view.text}\n\n${t(locale, 'pendingText')}`, view.keyboard)
}

async function editOrReply(grammyCtx: Context, text: string, keyboard: InlineKeyboard): Promise<void> {
  try {
    await grammyCtx.editMessageText(text, { reply_markup: keyboard })
  } catch {
    await grammyCtx.reply(text, { reply_markup: keyboard }).catch(() => undefined)
  }
}

async function ensureProgress(runtime: BotRuntime, chatId: number, sessionId: string, text: string): Promise<void> {
  if (runtime.progress.has(sessionId)) return
  const silent = runtime.store.get(String(chatId))?.sound === false
  try {
    const message = await runtime.bot.api.sendMessage(chatId, text, { disable_notification: silent })
    runtime.progress.set(sessionId, { chatId, messageId: message.message_id, lastEditAt: Date.now() })
  } catch (error: unknown) {
    runtime.logger.warn('progress-send-failed', messageOf(error), { chatId, sessionId })
  }
}

async function editProgress(
  runtime: BotRuntime,
  sessionId: string,
  text: string,
  force: boolean,
): Promise<void> {
  const state = runtime.progress.get(sessionId)
  if (state === undefined) return
  const now = Date.now()
  if (state.timer !== undefined) {
    clearTimeout(state.timer)
    state.timer = undefined
  }
  if (!force && now - state.lastEditAt < 1_500) {
    // Keep the newest stage instead of dropping it; the timer applies it once
    // the edit throttle has elapsed.
    state.pendingText = text
    state.timer = setTimeout(() => {
      state.timer = undefined
      const pending = state.pendingText
      state.pendingText = undefined
      if (pending !== undefined) void editProgress(runtime, sessionId, pending, true)
    }, 1_500 - (now - state.lastEditAt))
    return
  }
  state.lastEditAt = now
  state.pendingText = undefined
  try {
    await runtime.bot.api.editMessageText(state.chatId, state.messageId, text)
  } catch (error: unknown) {
    const telegram = telegramErrorOf(error)
    if (telegram.description?.includes('message is not modified') === true) return
    runtime.logger.warn('progress-edit-failed', messageOf(error), { sessionId })
  }
}

function clearProgress(runtime: BotRuntime, sessionId: string): void {
  const state = runtime.progress.get(sessionId)
  if (state?.timer !== undefined) clearTimeout(state.timer)
  runtime.progress.delete(sessionId)
}

async function sendText(runtime: BotRuntime, chatId: number, text: string, silent = false): Promise<boolean> {
  let sent = 0
  let failed = 0
  for (const part of splitText(text, 15_000)) {
    if (runtime.rich) {
      try {
        await runtime.bot.api.sendRichMessage(chatId, { markdown: part }, { disable_notification: silent })
        sent += 1
        continue
      } catch (error: unknown) {
        runtime.logger.warn('rich-send-failed', messageOf(error), { chatId, chars: part.length })
      }
      try {
        const html = `<p>${escapeHtml(part).replaceAll('\n', '<br>')}</p>`
        await runtime.bot.api.sendRichMessage(chatId, { html }, { disable_notification: silent })
        sent += 1
        continue
      } catch (error: unknown) {
        runtime.logger.warn('rich-html-send-failed', messageOf(error), { chatId, chars: part.length })
      }
    }
    for (const plain of splitText(part, 3_800)) {
      try {
        await runtime.bot.api.sendMessage(chatId, plain, { disable_notification: silent })
        sent += 1
      } catch (error: unknown) {
        failed += 1
        runtime.logger.error('send-failed', messageOf(error), { chatId, chars: plain.length })
      }
    }
  }
  // A partial split is a failed delivery: the delivery marker must not advance,
  // so the next open retries the answer instead of silently losing a chunk.
  return sent > 0 && failed === 0
}

function assistantText(event: { readonly data: unknown }): string {
  const data = asRecord(event.data)
  const message = asRecord(data?.['message'])
  const content = message?.['content']
  if (!Array.isArray(content)) return ''
  return content
    .map(block => asRecord(block))
    .filter((block): block is Record<string, unknown> => block !== undefined)
    .filter(block => block['type'] === 'text' && typeof block['text'] === 'string')
    .map(block => block['text'] as string)
    .join('\n\n')
    .trim()
}

/**
 * Serialize answer deliveries per chat+Session. The live event path and the
 * catch-up-on-open path can otherwise race on the same answer (for example
 * opening a Session exactly when its final message commits) and send it twice.
 */
function queueAnswer(
  runtime: BotRuntime,
  chatId: number,
  sessionId: string,
  task: () => Promise<void>,
): Promise<void> {
  const key = `${chatId}:${sessionId}`
  const previous = runtime.answerQueues.get(key) ?? Promise.resolve()
  const next = previous.then(task, task)
  runtime.answerQueues.set(key, next)
  const cleanup = (): void => {
    if (runtime.answerQueues.get(key) === next) runtime.answerQueues.delete(key)
  }
  void next.then(cleanup, cleanup)
  return next
}

interface LastAnswer {
  readonly seq: number
  readonly text: string
}

/**
 * Read the current Session surface and return its last assistant message.
 * Uses the same projection/read service as Web; reading history never prompts
 * the model and adds nothing to the context. A tool-only or empty final step
 * yields `undefined`, so the caller stays silent.
 */
async function readLastAnswer(runtime: BotRuntime, sessionId: string): Promise<LastAnswer | undefined> {
  const query = runtime.sessionQuery
  if (query === undefined) {
    runtime.logger.warn('catchup-unavailable', 'sessionQuery is not available; cannot replay the last answer', { sessionId })
    return undefined
  }
  if (typeof query.readSurface !== 'function') {
    runtime.logger.warn('catchup-unavailable', 'sessionQuery.readSurface is not available', { sessionId })
    return undefined
  }
  try {
    const { events } = await query.readSurface(sessionId)
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]!
      if (event.type !== 'assistant/message') continue
      const text = assistantText(event)
      return text.length === 0 ? undefined : { seq: event.seq, text }
    }
    return undefined
  } catch (error: unknown) {
    runtime.logger.warn('last-answer-read-failed', messageOf(error), { sessionId })
    return undefined
  }
}

/**
 * Replay the last assistant answer once when a chat opens a Session.
 * The delivery marker is the Session event `seq`, not a Telegram message id:
 * Telegram does not let a bot read chat history, so the only reliable way to
 * avoid duplicates is to remember which answer was already delivered.
 */
async function catchUpLastAnswer(runtime: BotRuntime, chatId: number, sessionId: string): Promise<void> {
  try {
    await queueAnswer(runtime, chatId, sessionId, async () => {
      const last = await readLastAnswer(runtime, sessionId)
      if (last === undefined) {
        runtime.logger.info('catchup-skipped', 'no assistant answer to replay', { chatId, sessionId, reason: 'no-answer' })
        return
      }
      const delivered = runtime.store.deliveredSeq(chatId, sessionId)
      if (delivered !== undefined && last.seq <= delivered) {
        runtime.logger.info('catchup-skipped', 'last answer already delivered', {
          chatId,
          sessionId,
          seq: last.seq,
          delivered,
        })
        return
      }
      const silent = runtime.store.get(String(chatId))?.sound === false
      const sent = await sendText(runtime, chatId, last.text, silent)
      if (!sent) {
        runtime.logger.warn('catchup-failed', 'last answer send failed', { chatId, sessionId, seq: last.seq })
        return
      }
      await runtime.store.setDeliveredSeq(chatId, sessionId, last.seq)
      runtime.logger.info('catchup-sent', 'last answer replayed', {
        chatId,
        sessionId,
        seq: last.seq,
        chars: last.text.length,
      })
    })
  } catch (error: unknown) {
    runtime.logger.error('catchup-failed', messageOf(error), { chatId, sessionId })
  }
}

interface PresentedFile {
  readonly path: string
  readonly description?: string
}

interface PresentedEvent {
  readonly seq: number
  readonly turn: number | undefined
  readonly files: readonly PresentedFile[]
}

function presentedEventOf(event: { readonly seq: number; readonly data: Record<string, unknown> }): PresentedEvent {
  const data = asRecord(event.data)
  const rawFiles = data?.['files']
  const files: PresentedFile[] = []
  if (Array.isArray(rawFiles)) {
    for (const raw of rawFiles) {
      const record = asRecord(raw)
      const path = record?.['path']
      if (typeof path !== 'string' || path.length === 0) continue
      const description = record?.['description']
      files.push({
        path,
        ...(typeof description === 'string' && description.length > 0 ? { description } : {}),
      })
    }
  }
  return {
    seq: event.seq,
    turn: typeof data?.['turn'] === 'number' ? data['turn'] : undefined,
    files,
  }
}

/**
 * Read presented-file events that are still pending for this chat. Catch-up
 * mirrors the text path: only the newest turn with deliverables is replayed,
 * while a partially delivered event is resumed from its own turn.
 */
async function readPresentedEvents(
  runtime: BotRuntime,
  sessionId: string,
  deliveredSeq: number,
  pendingSeq: number | undefined,
): Promise<PresentedEvent[]> {
  const query = runtime.sessionQuery
  if (query === undefined || typeof query.readSession !== 'function') {
    runtime.logger.warn('deliverables-unavailable', 'sessionQuery.readSession is not available', { sessionId })
    return []
  }
  let candidateSeqs: Set<number> | undefined
  if (typeof query.listEvents === 'function') {
    try {
      const records = await query.listEvents(sessionId)
      const seqs = records
        .filter(record => record.type === 'deliverables/presented' && record.seq > deliveredSeq)
        .map(record => record.seq)
      if (seqs.length === 0) return []
      candidateSeqs = new Set(seqs)
    } catch (error: unknown) {
      runtime.logger.warn('deliverables-list-failed', messageOf(error), { sessionId })
    }
  }
  const snapshot = await query.readSession(sessionId)
  const events: PresentedEvent[] = []
  for (const event of snapshot.events) {
    if (event.type !== 'deliverables/presented' || event.seq <= deliveredSeq) continue
    if (candidateSeqs !== undefined && !candidateSeqs.has(event.seq)) continue
    events.push(presentedEventOf(event))
  }
  events.sort((left, right) => left.seq - right.seq)
  if (events.length === 0) return events
  if (pendingSeq !== undefined) {
    const pendingTurn = events.find(event => event.seq === pendingSeq)?.turn
    if (pendingTurn !== undefined) return events.filter(event => event.turn === pendingTurn)
  }
  const newestTurn = Math.max(...events.map(event => event.turn ?? -1))
  return newestTurn < 0 ? events : events.filter(event => (event.turn ?? -1) === newestTurn)
}

async function sendPresentedFile(
  runtime: BotRuntime,
  chatId: number,
  locale: Locale,
  silent: boolean,
  file: PresentedFile,
): Promise<boolean> {
  const name = safeFileName(file.path, 'file')
  try {
    const info = await stat(file.path)
    if (!info.isFile()) {
      runtime.logger.warn('deliverable-missing', 'presented path is not a regular file', { chatId, name })
      await sendPlain(runtime, chatId, `${t(locale, 'fileMissing')} ${name}`, silent)
      return true
    }
    if (info.size > TELEGRAM_UPLOAD_LIMIT) {
      runtime.logger.warn('deliverable-too-large', 'presented file exceeds the Telegram send limit', {
        chatId,
        name,
        bytes: info.size,
      })
      await sendPlain(runtime, chatId, `${t(locale, 'fileTooBigToSend')} ${name}`, silent)
      return true
    }
    const data = await readFile(file.path)
    const caption = file.description === undefined ? undefined : truncate(file.description, 1_024)
    await runtime.bot.api.sendDocument(chatId, new InputFile(data, name), {
      ...(caption === undefined ? {} : { caption }),
      ...(silent ? { disable_notification: true } : {}),
    })
    runtime.logger.info('deliverable-sent', 'presented file sent to Telegram', {
      chatId,
      name,
      bytes: info.size,
    })
    return true
  } catch (error: unknown) {
    const code = codeOf(error)
    if (code === 'ENOENT' || code === 'EACCES' || code === 'EISDIR') {
      runtime.logger.warn('deliverable-missing', messageOf(error), { chatId, name })
      await sendPlain(runtime, chatId, `${t(locale, 'fileMissing')} ${name}`, silent)
      return true
    }
    const telegram = telegramErrorOf(error)
    if (telegram.error_code === 400 || telegram.error_code === 413) {
      runtime.logger.error('deliverable-rejected', messageOf(error), {
        chatId,
        name,
        ...(telegram.error_code === undefined ? {} : { telegramCode: telegram.error_code }),
      })
      await sendPlain(runtime, chatId, `${t(locale, 'fileSendFailed')} ${name}`, silent)
      return true
    }
    runtime.logger.error('deliverable-send-failed', messageOf(error), {
      chatId,
      name,
      ...(telegram.error_code === undefined ? {} : { telegramCode: telegram.error_code }),
    })
    return false
  }
}

async function deliverPresentedForSession(
  runtime: BotRuntime,
  chatId: number,
  sessionId: string,
): Promise<void> {
  const existing = runtime.store.deliverableRecord(chatId, sessionId)
  const state = existing ?? { chatId: String(chatId), sessionId, seq: 0, at: 0 }
  const events = await readPresentedEvents(runtime, sessionId, state.seq, state.pendingSeq)
  if (events.length === 0) return
  const binding = runtime.store.get(String(chatId))
  const locale = binding?.locale ?? 'ru'
  const silent = binding?.sound === false
  let seq = state.seq
  let pendingSeq = state.pendingSeq
  let pendingFiles = new Set(state.pendingFiles ?? [])
  for (const event of events) {
    if (event.seq <= seq) continue
    if (pendingSeq !== event.seq) {
      pendingSeq = event.seq
      pendingFiles = new Set()
      // Record the event before the first upload so a failed first file is
      // retried on the next turn/end or catch-up instead of being forgotten.
      await runtime.store.setDeliverableProgress(chatId, sessionId, {
        seq,
        pendingSeq: event.seq,
        pendingFiles: [],
      })
    }
    let failed = false
    for (let index = 0; index < event.files.length; index += 1) {
      if (pendingFiles.has(index)) continue
      const sent = await sendPresentedFile(runtime, chatId, locale, silent, event.files[index]!)
      if (!sent) {
        failed = true
        break
      }
      pendingFiles.add(index)
      await runtime.store.setDeliverableProgress(chatId, sessionId, {
        seq,
        pendingSeq: event.seq,
        pendingFiles: [...pendingFiles],
      })
    }
    if (failed) {
      runtime.logger.warn('deliverables-incomplete', 'some presented files could not be sent; they will retry', {
        chatId,
        sessionId,
        seq: event.seq,
        sent: pendingFiles.size,
        total: event.files.length,
      })
      return
    }
    seq = event.seq
    pendingSeq = undefined
    pendingFiles = new Set()
    await runtime.store.setDeliverableProgress(chatId, sessionId, { seq })
    runtime.logger.info('deliverables-delivered', 'presented files delivered', {
      chatId,
      sessionId,
      seq: event.seq,
      files: event.files.length,
    })
  }
}

/**
 * Serialize presented-file delivery with answer text on the same chat/session
 * queue, and never let a failed file delivery break the turn lifecycle.
 */
function queueDeliverables(runtime: BotRuntime, chatId: number, sessionId: string): Promise<void> {
  return queueAnswer(runtime, chatId, sessionId, async () => {
    try {
      await deliverPresentedForSession(runtime, chatId, sessionId)
    } catch (error: unknown) {
      runtime.logger.error('deliverables-failed', messageOf(error), { chatId, sessionId })
    }
  })
}

async function catchUpDeliverables(runtime: BotRuntime, chatId: number, sessionId: string): Promise<void> {
  await queueDeliverables(runtime, chatId, sessionId)
}

function turnEndText(event: DshSessionEvent, locale: Locale): string {
  const data = asRecord(event.data)
  const reason = asRecord(data?.['reason'])
  const kind = typeof reason?.['kind'] === 'string' ? reason['kind'] : 'error'
  switch (kind) {
    case 'completed': return t(locale, 'done')
    case 'aborted': return t(locale, 'stopped')
    case 'max-tokens': return t(locale, 'maxTokens')
    case 'interrupted': return t(locale, 'interrupted')
    case 'blocked': return t(locale, 'blocked')
    default: return t(locale, 'error')
  }
}

/**
 * Resolve the Telegram chat that should see a Session's events. The active
 * binding is authoritative, but a Session prompted from Telegram stays routed
 * after the user switches to another workspace or session, so its progress and
 * final answer keep arriving in parallel.
 */
function chatForSession(runtime: BotRuntime, sessionId: string): string | undefined {
  const tracked = runtime.sessionChats.get(sessionId)
  if (tracked !== undefined) return String(tracked)
  return runtime.store.sessionChat(sessionId)
}

interface AnswerTarget {
  readonly chatId: number
  readonly binding: ChatBinding | undefined
  /** Whether this exact Session is the one currently open in the Telegram chat. */
  readonly active: boolean
}

function answerTargetForSession(runtime: BotRuntime, sessionId: string): AnswerTarget | undefined {
  const chatIdRaw = chatForSession(runtime, sessionId)
  if (chatIdRaw === undefined) return undefined
  const chatId = Number(chatIdRaw)
  if (!Number.isSafeInteger(chatId)) return undefined
  const binding = runtime.store.get(chatIdRaw)
  return { chatId, binding, active: binding?.activeSessionId === sessionId }
}

function workspaceTitleFor(runtime: BotRuntime, sessionId: string): string | undefined {
  return runtime.workspaces.list().find(workspace => workspace.sessionIds.includes(sessionId))?.title
}

/**
 * Tell the Telegram chat that a question or approval for another Session is
 * waiting in Web. This never claims the request: the Web answerer still gets it
 * through `next()`.
 */
async function notifyWebWaiting(
  runtime: BotRuntime,
  target: AnswerTarget,
  locale: Locale,
  sessionId: string,
  kind: 'question' | 'approval',
  toolName?: string,
): Promise<void> {
  const workspace = workspaceTitleFor(runtime, sessionId) ?? '—'
  const place = `${workspace} / ${t(locale, 'session')} ${sessionId.slice(0, 8)}`
  const head = kind === 'question' ? t(locale, 'webWaitingQuestion') : t(locale, 'webWaitingApproval')
  const subject = kind === 'approval' && toolName !== undefined ? ` (${toolName})` : ''
  const text = `${head}${subject}: ${place}\n${t(locale, 'webWaitingHint')}`
  await sendPlain(runtime, target.chatId, text, target.binding?.sound === false)
}

/** Sessions without their own Telegram route still report to the admin chat. */
function webNoticeTarget(runtime: BotRuntime, target: AnswerTarget | undefined): AnswerTarget | undefined {
  if (target !== undefined) return target
  const admin = runtime.adminUserId
  if (admin === undefined) return undefined
  return { chatId: admin, binding: runtime.store.get(String(admin)), active: false }
}

const WEB_WAITING_NOTICE_MS = 15_000

/**
 * Ping the Telegram chat only when Web has not settled the request quickly.
 * If the user is already answering in Web, the notice is cancelled, so the
 * bot does not duplicate every Web card.
 */
function scheduleWebWaitingNotice(
  runtime: BotRuntime,
  target: AnswerTarget | undefined,
  sessionId: string,
  kind: 'question' | 'approval',
  answered: Promise<unknown>,
  toolName?: string,
  delayMs: number = WEB_WAITING_NOTICE_MS,
): void {
  const noticeTarget = webNoticeTarget(runtime, target)
  if (noticeTarget === undefined) return
  const locale = noticeTarget.binding?.locale ?? 'ru'
  let settled = false
  const timer = setTimeout(() => {
    if (settled) return
    runtime.logger.info('web-waiting-notice', 'notifying Telegram about a Web request', {
      chatId: noticeTarget.chatId,
      sessionId,
      kind,
      ...(toolName === undefined ? {} : { toolName }),
    })
    void notifyWebWaiting(runtime, noticeTarget, locale, sessionId, kind, toolName)
  }, delayMs)
  timer.unref?.()
  void answered.then(
    () => { settled = true; clearTimeout(timer) },
    () => { settled = true; clearTimeout(timer) },
  )
}

async function handleSessionEvent(runtime: BotRuntime, session: DshSession, event: DshSessionEvent): Promise<void> {
  if (session.header.origin === 'subagent') return
  const chatIdRaw = chatForSession(runtime, session.id)
  if (chatIdRaw === undefined) return
  const chatId = Number(chatIdRaw)
  if (!Number.isSafeInteger(chatId)) return
  const binding = runtime.store.get(chatIdRaw)
  const locale = binding?.locale ?? 'ru'
  const silent = binding?.sound === false

  switch (event.type) {
    case 'turn/start':
      runtime.logger.info('turn-start', 'session turn started', {
        chatId,
        sessionId: session.id,
        active: binding?.activeSessionId === session.id,
      })
      await ensureProgress(runtime, chatId, session.id, t(locale, 'thinking'))
      break
    case 'tool/call': {
      const data = asRecord(event.data)
      const name = typeof data?.['name'] === 'string' ? data['name'] : 'tool'
      const detail = toolDetail(data?.['arguments'])
      const label = detail === undefined ? `🔧 ${name}` : `🔧 ${name}: ${truncate(detail.split('\n')[0] ?? detail, 60)}`
      await editProgress(runtime, session.id, label, false)
      break
    }
    case 'assistant/message': {
      const text = assistantText(event)
      if (text.length === 0) break
      await editProgress(runtime, session.id, t(locale, 'writing'), false)
      const seq = typeof event.seq === 'number' ? event.seq : undefined
      await queueAnswer(runtime, chatId, session.id, async () => {
        if (seq !== undefined) {
          const delivered = runtime.store.deliveredSeq(chatId, session.id)
          if (delivered !== undefined && seq <= delivered) return
        }
        const sent = await sendText(runtime, chatId, text, silent)
        if (sent && seq !== undefined) await runtime.store.setDeliveredSeq(chatId, session.id, seq)
      })
      break
    }
    case 'deliverables/presented': {
      const data = asRecord(event.data)
      const files = Array.isArray(data?.['files']) ? data['files'] : []
      runtime.pendingDeliverables.add(session.id)
      runtime.logger.info('deliverables-declared', 'agent presented files for the user', {
        chatId,
        sessionId: session.id,
        seq: event.seq,
        files: files.length,
      })
      break
    }
    case 'turn/end': {
      await editProgress(runtime, session.id, turnEndText(event, locale), true)
      clearProgress(runtime, session.id)
      const declared = runtime.pendingDeliverables.delete(session.id)
      const pendingRecord = runtime.store.deliverableRecord(chatId, session.id)
      if (declared || pendingRecord?.pendingSeq !== undefined) {
        await queueDeliverables(runtime, chatId, session.id)
      }
      runtime.sessionChats.delete(session.id)
      void maybeWarnLowBalance(runtime, chatId, locale, silent)
      break
    }
    default:
      break
  }
}

function errorText(locale: Locale, error: unknown): string {
  const code = codeOf(error)
  if (code === 'session/writer-held') return t(locale, 'busy')
  if (code === 'session/not-found') return t(locale, 'sessionMissing')
  if (code === 'workspace/not-found') return t(locale, 'workspaceMissing')
  return messageOf(error)
}

async function startPolling(bot: Bot, logger: PluginLogger, signal: AbortSignal): Promise<void> {
  let attempt = 0
  while (!signal.aborted) {
    try {
      await bot.start({
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: true,
        onStart: info => logger.info('polling', `polling as @${info.username}`, { attempt: attempt + 1 }),
      })
      return
    } catch (error: unknown) {
      if (signal.aborted) return
      const telegram = telegramErrorOf(error)
      if (telegram.error_code === 401) {
        logger.error('polling-unauthorized', 'Telegram rejected the bot token; update credentials and restart the Host')
        return
      }
      attempt += 1
      const delay = Math.min(60_000, 1_000 * 2 ** Math.min(attempt, 6))
      logger.error('polling-failed', messageOf(error), {
        attempt,
        retryInMs: delay,
        ...(telegram.error_code === undefined ? {} : { telegramCode: telegram.error_code }),
      })
      await sleep(delay, signal)
    }
  }
}

async function runBot(
  ctx: HarnessContext,
  config: Config,
  workspaces: WorkspaceRegistry,
  sessions: SessionController,
  credentials: Credentials | undefined,
  logger: PluginLogger,
  signal: AbortSignal,
  publish: (bot: Bot) => void,
): Promise<void> {
  logger.info('starting', 'resolving bot token')
  const token = await resolveBotToken(ctx, config, credentials, signal)
  if (signal.aborted) return
  if (token === undefined) {
    logger.warn('token-missing', 'Telegram bot token is not configured; open Plugins -> @shliamb/dsh-telegram-bot to set it')
    return
  }
  const adminUserId = config.adminUserId ?? config.allowedUserIds?.[0]
  const allowedUserIds = new Set(config.allowedUserIds ?? [])
  if (adminUserId !== undefined) allowedUserIds.add(adminUserId)

  const bot = new Bot(token, config.apiRoot === undefined ? undefined : { client: { apiRoot: config.apiRoot } })
  publish(bot)
  const store = await BindingStore.open(
    ctx.get('storageDomain') as Parameters<typeof BindingStore.open>[0],
    logger,
  )
  if (signal.aborted) {
    await store.close()
    return
  }
  const account = (ctx.get('deepseekAccount') ?? ctx.get('accountController')) as AccountController | undefined
  if (account === undefined) {
    logger.warn('balance-unavailable', 'neither deepseekAccount nor accountController is available')
  }
  const tokenMeter = ctx.get('tokenMeter') as TokenMeter | undefined
  const sessionProjections = ctx.get('sessionProjections') as SessionProjections | undefined
  const sessionQuery = ctx.get('sessionQuery') as SessionQuery | undefined
  const commands = ctx.get('commands') as CommandsService | undefined
  const fileUploads = ctx.get('fileUploads') as FileUploads | undefined
  if (fileUploads === undefined) {
    logger.warn('attachments-unavailable', 'fileUploads is unavailable; Telegram files cannot be accepted')
  }
  const runtime: BotRuntime = {
    bot,
    store,
    workspaces,
    sessions,
    account,
    tokenMeter,
    sessionProjections,
    sessionQuery,
    commands,
    fileUploads,
    apiRoot: (config.apiRoot ?? 'https://api.telegram.org').replace(/\/+$/, ''),
    adminUserId,
    allowedUserIds: [...allowedUserIds],
    logger,
    progress: new Map(),
    sessionChats: new Map(),
    queues: new Map(),
    pendingPrompt: new Map(),
    pendingApprovals: new Map(),
    pendingApprovalChats: new Map(),
    pendingQuestions: new Map(),
    pendingQuestionChats: new Map(),
    questionQueues: new Map(),
    balanceCache: { at: 0 },
    lowBalanceWarnedAt: new Map(),
    answerQueues: new Map(),
    eventQueues: new Map(),
    pendingDeliverables: new Set(),
    rich: config.rich !== false,
    lowBalanceUsd: config.lowBalanceUsd ?? 1,
  }
  logger.info('bot-created', 'Telegram client created')

  const disposers: Array<() => void> = []
  disposers.push(ctx.on('session/event', (session, event) => {
    // Keep per-Session event handling ordered: the final text must be sent
    // before the presented files from the same turn, and turn/end must not
    // overtake an earlier assistant message.
    const previous = runtime.eventQueues.get(session.id) ?? Promise.resolve()
    const next = previous.then(() => handleSessionEvent(runtime, session, event)).catch((error: unknown) => {
      logger.error('event-failed', messageOf(error), { sessionId: session.id, event: event.type })
    })
    runtime.eventQueues.set(session.id, next)
    void next.finally(() => {
      if (runtime.eventQueues.get(session.id) === next) runtime.eventQueues.delete(session.id)
    })
  }))
  // Answerers run as a waterfall, and the Web bridge is registered earlier.
  // Prepending lets the bot decide first: it claims questions for the active
  // Telegram Session and delegates everything else to Web.
  disposers.push(ctx.on('approval/request', (request, next) => handleApproval(runtime, request, next), { prepend: true }))
  disposers.push(ctx.on('user-questions/request', (request, next) => handleQuestion(runtime, request, next), { prepend: true }))

  // Log Telegram API failures once per method per 30 seconds; polling can
  // otherwise flood the file during a network outage.
  const lastApiError = new Map<string, number>()
  bot.api.config.use(async (prev, method, payload, callSignal) => {
    try {
      return await prev(method, payload, callSignal)
    } catch (error: unknown) {
      const now = Date.now()
      const last = lastApiError.get(method) ?? 0
      if (now - last >= 30_000) {
        lastApiError.set(method, now)
        logger.error('telegram-api', messageOf(error), {
          method,
          ...(telegramErrorOf(error).error_code === undefined ? {} : { telegramCode: telegramErrorOf(error).error_code }),
        })
      }
      throw error
    }
  })

  const deniedUsers = new Set<number>()
  bot.use(async (grammyCtx, next) => {
    const userId = grammyCtx.from?.id
    if (userId === undefined || !runtime.allowedUserIds.includes(userId)) {
      if (userId !== undefined && !deniedUsers.has(userId)) {
        deniedUsers.add(userId)
        logger.warn('unauthorized', 'ignored an update from a user outside the allowlist', {
          userId,
          chatType: grammyCtx.chat?.type ?? 'unknown',
        })
      }
      return
    }
    if (grammyCtx.chat?.type !== 'private') {
      logger.warn('non-private', 'ignored an update from a non-private chat', {
        userId,
        chatType: grammyCtx.chat?.type ?? 'unknown',
      })
      return
    }
    // Event-driven messages (progress, final answer, questions) read the
    // binding locale, while handlers read the update. Keep the binding in sync
    // so changing the Telegram interface language takes effect immediately.
    const locale = localeOf(grammyCtx.from?.language_code)
    const binding = store.get(grammyCtx.chat.id)
    if (binding !== undefined && binding.locale !== locale) {
      await store.set({ ...binding, locale, updatedAt: Date.now() })
    }
    await next()
  })

  bot.command('start', async grammyCtx => {
    const locale = localeOf(grammyCtx.from?.language_code)
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const binding = store.get(chatId)
    if (binding !== undefined) {
      await store.set({ ...binding, locale, updatedAt: Date.now() })
    }
    await sendMainMenu(runtime, chatId, locale, undefined, true)
  })

  bot.command('menu', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    await sendMainMenu(runtime, chatId, locale, undefined, true)
  })

  bot.command('new', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    const userId = grammyCtx.from?.id
    if (chatId === undefined || userId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    const binding = store.get(chatId)
    const workspace = binding?.activeWorkspaceId === undefined ? undefined : workspaces.get(binding.activeWorkspaceId)
    if (workspace === undefined) {
      await sendWorkspaceView(grammyCtx, workspaces.list(), store, locale)
      return
    }
    try {
      const pending = runtime.pendingPrompt.get(chatId)
      const view = await createSessionForWorkspace(runtime, chatId, userId, workspace, locale, pending)
      await grammyCtx.reply(view.text, { reply_markup: view.keyboard })
      logger.info('session-created', 'created a Session for the workspace', {
        chatId,
        workspaceId: workspace.id,
      })
    } catch (error: unknown) {
      logger.error('session-create-failed', messageOf(error), { chatId, workspaceId: workspace.id })
      await grammyCtx.reply(`⚠️ ${t(locale, 'createFailed')} ${errorText(locale, error)}`)
    }
  })

  bot.command('stop', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    await grammyCtx.reply(await stopActive(runtime, chatId, locale))
  })

  bot.command('status', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    await grammyCtx.reply(await statusText(runtime, chatId, locale))
  })

  bot.command('compact', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    const binding = store.get(chatId)
    if (binding?.activeSessionId === undefined) {
      await grammyCtx.reply(t(locale, 'noActiveSession'))
      return
    }
    const waitingId = await sendRich(runtime, chatId, buildCompactWaitingView(locale), binding.sound === false)
    const text = await runCompact(runtime, chatId, locale, binding.activeSessionId)
    if (waitingId === undefined) await grammyCtx.reply(text)
    else await editRich(runtime, chatId, waitingId, buildCompactResultView(text, locale))
    await sendMainMenu(runtime, chatId, locale, undefined, true)
  })

  bot.callbackQuery(/^ws:(.+)$/, async grammyCtx => {
    const workspaceId = grammyCtx.match[1]
    const chatId = grammyCtx.chat?.id
    const userId = grammyCtx.from?.id
    if (chatId === undefined || userId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    const workspace = workspaces.get(workspaceId)
    if (workspace === undefined) {
      await grammyCtx.answerCallbackQuery({ text: t(locale, 'notFound') })
      return
    }
    await grammyCtx.answerCallbackQuery({ text: t(locale, 'selected') }).catch(() => undefined)
    logger.info('workspace-selected', 'workspace selected', { chatId, workspaceId: workspace.id })
    const result = await chooseWorkspace(runtime, chatId, userId, workspace, locale)
    await editOrReply(grammyCtx, result.view.text, result.view.keyboard)
    if (result.openedSessionId !== undefined) {
      await catchUpLastAnswer(runtime, chatId, result.openedSessionId)
      await catchUpDeliverables(runtime, chatId, result.openedSessionId)
    }
  })

  bot.callbackQuery(/^s:(.+)$/, async grammyCtx => {
    const sessionId = grammyCtx.match[1]
    const chatId = grammyCtx.chat?.id
    const userId = grammyCtx.from?.id
    if (chatId === undefined || userId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    const binding = store.get(chatId)
    const workspace = binding?.activeWorkspaceId === undefined ? undefined : workspaces.get(binding.activeWorkspaceId)
    if (workspace === undefined) {
      await grammyCtx.answerCallbackQuery({ text: t(locale, 'workspaceMissing') })
      return
    }
    const sessionsForWorkspace = await listSessions(runtime, workspace)
    const session = sessionsForWorkspace.find(item => item.sessionId === sessionId)
    if (session === undefined) {
      await grammyCtx.answerCallbackQuery({ text: t(locale, 'sessionNotFound') })
      return
    }
    const pending = runtime.pendingPrompt.get(chatId)
    runtime.pendingPrompt.delete(chatId)
    await grammyCtx.answerCallbackQuery({ text: t(locale, 'selected') }).catch(() => undefined)
    const view = await activateSession(
      runtime,
      chatId,
      userId,
      workspace,
      session.sessionId,
      sessionTitle(session, locale),
      locale,
      pending,
    )
    await editOrReply(grammyCtx, view.text, view.keyboard)
    logger.info('session-selected', 'session selected', {
      chatId,
      workspaceId: workspace.id,
      sessionId: session.sessionId,
    })
    // A pending prompt is sent by activateSession immediately; replaying the
    // previous answer first would interleave with the new turn's progress.
    if (pending === undefined) await catchUpLastAnswer(runtime, chatId, session.sessionId)
    if (pending === undefined) await catchUpDeliverables(runtime, chatId, session.sessionId)
  })

  bot.callbackQuery('new', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    const userId = grammyCtx.from?.id
    if (chatId === undefined || userId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    const binding = store.get(chatId)
    const workspace = binding?.activeWorkspaceId === undefined ? undefined : workspaces.get(binding.activeWorkspaceId)
    if (workspace === undefined) {
      await grammyCtx.answerCallbackQuery({ text: t(locale, 'choose') }).catch(() => undefined)
      const view = buildWorkspaceView(workspaces.list(), store.get(chatId), locale)
      await editOrReply(grammyCtx, view.text, view.keyboard)
      return
    }
    await grammyCtx.answerCallbackQuery({ text: t(locale, 'selected') }).catch(() => undefined)
    try {
      const pending = runtime.pendingPrompt.get(chatId)
      const view = await createSessionForWorkspace(runtime, chatId, userId, workspace, locale, pending)
      await editOrReply(grammyCtx, view.text, view.keyboard)
      logger.info('session-created', 'created a Session for the workspace', {
        chatId,
        workspaceId: workspace.id,
      })
    } catch (error: unknown) {
      logger.error('session-create-failed', messageOf(error), { chatId, workspaceId: workspace.id })
      await grammyCtx.reply(`⚠️ ${t(locale, 'createFailed')} ${errorText(locale, error)}`).catch(() => undefined)
    }
  })

  bot.callbackQuery('menu:workspaces', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    await grammyCtx.answerCallbackQuery().catch(() => undefined)
    const view = buildWorkspaceView(workspaces.list(), store.get(chatId), locale)
    await editOrReply(grammyCtx, view.text, view.keyboard)
  })

  bot.callbackQuery('menu:sessions', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    const binding = store.get(chatId)
    const workspace = binding?.activeWorkspaceId === undefined ? undefined : workspaces.get(binding.activeWorkspaceId)
    await grammyCtx.answerCallbackQuery().catch(() => undefined)
    if (workspace === undefined) {
      const view = buildWorkspaceView(workspaces.list(), store.get(chatId), locale)
      await editOrReply(grammyCtx, view.text, view.keyboard)
      return
    }
    const sessionsForWorkspace = await listSessions(runtime, workspace)
    const view = buildSessionsView(workspace, sessionsForWorkspace, locale, binding?.activeSessionId)
    await editOrReply(grammyCtx, view.text, view.keyboard)
  })

  bot.callbackQuery('menu:refresh', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    await grammyCtx.answerCallbackQuery().catch(() => undefined)
    const view = buildWorkspaceView(workspaces.list(), store.get(chatId), locale)
    await editOrReply(grammyCtx, view.text, view.keyboard)
  })

  bot.callbackQuery('menu:home', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    await grammyCtx.answerCallbackQuery().catch(() => undefined)
    await sendMainMenu(runtime, chatId, locale, grammyCtx.callbackQuery?.message?.message_id, true)
  })

  bot.callbackQuery('menu:sound', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    const userId = grammyCtx.from?.id
    if (chatId === undefined || userId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    const binding = store.get(chatId)
    const sound = binding?.sound === false
    const next: ChatBinding = binding === undefined
      ? { chatId: String(chatId), userId, sound, updatedAt: Date.now() }
      : { ...binding, sound, updatedAt: Date.now() }
    await store.set(next)
    await grammyCtx.answerCallbackQuery({ text: sound ? t(locale, 'soundOn') : t(locale, 'soundOff') }).catch(() => undefined)
    await sendMainMenu(runtime, chatId, locale, grammyCtx.callbackQuery?.message?.message_id)
  })

  bot.callbackQuery('menu:stop', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    await grammyCtx.answerCallbackQuery().catch(() => undefined)
    const view = buildStopView(locale)
    const messageId = grammyCtx.callbackQuery?.message?.message_id
    if (messageId !== undefined) await editRich(runtime, chatId, messageId, view)
    else await sendRich(runtime, chatId, view)
  })

  bot.callbackQuery('stop:yes', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    const text = await stopActive(runtime, chatId, locale)
    await grammyCtx.answerCallbackQuery({ text: truncate(text, 180) }).catch(() => undefined)
    await sendMainMenu(runtime, chatId, locale, grammyCtx.callbackQuery?.message?.message_id)
  })

  bot.callbackQuery('menu:compact', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    const binding = store.get(chatId)
    if (binding?.activeSessionId === undefined) {
      await grammyCtx.answerCallbackQuery({ text: t(locale, 'noActiveSession') }).catch(() => undefined)
      return
    }
    await grammyCtx.answerCallbackQuery().catch(() => undefined)
    const state = await getMenuState(runtime, chatId, locale)
    const view = buildCompactView(state, locale)
    const messageId = grammyCtx.callbackQuery?.message?.message_id
    if (messageId !== undefined) await editRich(runtime, chatId, messageId, view)
    else await sendRich(runtime, chatId, view)
  })

  bot.callbackQuery('compact:yes', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    const binding = store.get(chatId)
    if (binding?.activeSessionId === undefined) {
      await grammyCtx.answerCallbackQuery({ text: t(locale, 'noActiveSession') }).catch(() => undefined)
      return
    }
    await grammyCtx.answerCallbackQuery().catch(() => undefined)
    const messageId = grammyCtx.callbackQuery?.message?.message_id
    if (messageId !== undefined) await editRich(runtime, chatId, messageId, buildCompactWaitingView(locale))
    const text = await runCompact(runtime, chatId, locale, binding.activeSessionId)
    const view = buildCompactResultView(text, locale)
    if (messageId !== undefined) await editRich(runtime, chatId, messageId, view)
    else await sendRich(runtime, chatId, view)
  })

  bot.callbackQuery('admin:home', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    if (runtime.adminUserId === undefined || grammyCtx.from?.id !== runtime.adminUserId) {
      await grammyCtx.answerCallbackQuery({ text: t(locale, 'accessDenied') }).catch(() => undefined)
      return
    }
    await grammyCtx.answerCallbackQuery().catch(() => undefined)
    const messageId = grammyCtx.callbackQuery?.message?.message_id
    if (messageId !== undefined) await editRich(runtime, chatId, messageId, buildAdminView(locale))
    else await sendRich(runtime, chatId, buildAdminView(locale))
  })

  bot.callbackQuery('admin:logs', async grammyCtx => {
    const locale = localeOf(grammyCtx.from?.language_code)
    if (runtime.adminUserId === undefined || grammyCtx.from?.id !== runtime.adminUserId) {
      await grammyCtx.answerCallbackQuery({ text: t(locale, 'accessDenied') }).catch(() => undefined)
      return
    }
    await grammyCtx.answerCallbackQuery().catch(() => undefined)
    await sendLogs(grammyCtx, locale, logger)
  })

  bot.callbackQuery('admin:restart', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    if (runtime.adminUserId === undefined || grammyCtx.from?.id !== runtime.adminUserId) {
      await grammyCtx.answerCallbackQuery({ text: t(locale, 'accessDenied') }).catch(() => undefined)
      return
    }
    await grammyCtx.answerCallbackQuery().catch(() => undefined)
    const messageId = grammyCtx.callbackQuery?.message?.message_id
    if (messageId !== undefined) await editRich(runtime, chatId, messageId, buildRestartView(locale))
    else await sendRich(runtime, chatId, buildRestartView(locale))
  })

  bot.callbackQuery('admin:restart:yes', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    if (runtime.adminUserId === undefined || grammyCtx.from?.id !== runtime.adminUserId) {
      await grammyCtx.answerCallbackQuery({ text: t(locale, 'accessDenied') }).catch(() => undefined)
      return
    }
    await grammyCtx.answerCallbackQuery({ text: t(locale, 'restarting') }).catch(() => undefined)
    const messageId = grammyCtx.callbackQuery?.message?.message_id
    const view = homeOnlyView(t(locale, 'restartDone'), locale)
    if (messageId !== undefined) await editRich(runtime, chatId, messageId, view)
    else await sendRich(runtime, chatId, view)
    if (!restartHarness(logger)) {
      await sendPlain(runtime, chatId, `⚠️ ${t(locale, 'error')}`)
    }
  })

  bot.callbackQuery(/^ap:([^:]+):(a|r)$/, async grammyCtx => {
    const token = grammyCtx.match[1]
    const decision = grammyCtx.match[2]
    const pending = runtime.pendingApprovals.get(token)
    const locale = pending?.locale ?? localeOf(grammyCtx.from?.language_code)
    if (pending === undefined) {
      await grammyCtx.answerCallbackQuery({ text: t(locale, 'notFound') }).catch(() => undefined)
      return
    }
    const text = decision === 'a' ? t(locale, 'approvalAllowed') : t(locale, 'approvalRejected')
    await grammyCtx.answerCallbackQuery({ text }).catch(() => undefined)
    pending.finish(decision === 'a' ? 'allowed-once' : 'rejected')
    await editRich(runtime, pending.chatId, pending.messageId, homeOnlyView(text, locale))
  })

  bot.callbackQuery(/^q:([^:]+):(o|d|c|s)(?::(\d+))?$/, async grammyCtx => {
    const token = grammyCtx.match[1]
    const action = grammyCtx.match[2]
    const optionIndex = grammyCtx.match[3] === undefined ? undefined : Number(grammyCtx.match[3])
    const pending = runtime.pendingQuestions.get(token)
    const locale = pending?.locale ?? localeOf(grammyCtx.from?.language_code)
    if (pending === undefined || grammyCtx.chat?.id !== pending.chatId) {
      await grammyCtx.answerCallbackQuery({ text: t(locale, 'notFound') }).catch(() => undefined)
      return
    }
    if (action === 'o') {
      const option = optionIndex === undefined ? undefined : pending.question.options?.[optionIndex]
      if (option === undefined) {
        await grammyCtx.answerCallbackQuery({ text: t(locale, 'notFound') }).catch(() => undefined)
        return
      }
      if (pending.multi) {
        if (pending.selected.has(option.label)) pending.selected.delete(option.label)
        else pending.selected.add(option.label)
        await grammyCtx.answerCallbackQuery({
          text: truncate(`${t(locale, 'questionSelected')}: ${option.label}`, 180),
        }).catch(() => undefined)
        await editRich(runtime, pending.chatId, pending.messageId, buildQuestionView(pending, locale))
        return
      }
      await grammyCtx.answerCallbackQuery({
        text: truncate(`${t(locale, 'questionSelected')}: ${option.label}`, 180),
      }).catch(() => undefined)
      pending.finish({ id: pending.question.id, selected: [option.label] }, 'answered')
      return
    }
    if (action === 'd') {
      if (pending.selected.size === 0) {
        await grammyCtx.answerCallbackQuery({
          text: t(locale, 'questionNeedOption'),
          show_alert: true,
        }).catch(() => undefined)
        return
      }
      await grammyCtx.answerCallbackQuery({ text: t(locale, 'questionAnswered') }).catch(() => undefined)
      pending.finish({ id: pending.question.id, selected: [...pending.selected] }, 'answered')
      return
    }
    if (action === 'c') {
      pending.awaitingText = true
      await grammyCtx.answerCallbackQuery({ text: t(locale, 'questionCustomPrompt') }).catch(() => undefined)
      await editRich(runtime, pending.chatId, pending.messageId, buildQuestionView(pending, locale))
      return
    }
    await grammyCtx.answerCallbackQuery({ text: t(locale, 'questionSkipped') }).catch(() => undefined)
    pending.finish({ id: pending.question.id, selected: [] }, 'skipped')
  })

  bot.command('admin', async grammyCtx => {
    const chatId = grammyCtx.chat?.id
    if (chatId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    if (runtime.adminUserId === undefined || grammyCtx.from?.id !== runtime.adminUserId) {
      await grammyCtx.reply(t(locale, 'accessDenied')).catch(() => undefined)
      return
    }
    await sendRich(runtime, chatId, buildAdminView(locale))
  })

  bot.command('logs', async grammyCtx => {
    const locale = localeOf(grammyCtx.from?.language_code)
    if (runtime.adminUserId === undefined || grammyCtx.from?.id !== runtime.adminUserId) {
      await grammyCtx.reply(t(locale, 'accessDenied')).catch(() => undefined)
      return
    }
    await sendLogs(grammyCtx, locale, logger)
  })

  bot.on('message:text', async grammyCtx => {
    const text = grammyCtx.message.text
    const chatId = grammyCtx.chat.id
    const userId = grammyCtx.from.id
    const locale = localeOf(grammyCtx.from.language_code)
    const messageId = grammyCtx.message.message_id
    const questionToken = runtime.pendingQuestionChats.get(chatId)
    const pendingQuestion = questionToken === undefined ? undefined : runtime.pendingQuestions.get(questionToken)
    if (questionToken !== undefined && pendingQuestion === undefined) runtime.pendingQuestionChats.delete(chatId)
    const approvalToken = runtime.pendingApprovalChats.get(chatId)
    if (text.startsWith('/')) {
      const command = text.slice(1).split(/[ @]/, 1)[0]?.toLowerCase()
      if (command !== undefined && BOT_TEXT_COMMANDS.has(command)) return
      // A slash-prefixed custom answer is valid while a question is open (for
      // example a path); only commands are reserved.
      if (pendingQuestion === undefined && approvalToken === undefined) return
    }
    if (pendingQuestion !== undefined) {
      answerQuestionWithText(runtime, pendingQuestion, text)
      return
    }
    if (approvalToken !== undefined) {
      logger.info('approval-text-blocked', 'text ignored while an approval is pending', { chatId })
      await grammyCtx.reply(t(locale, 'approvalTextOnly')).catch(() => undefined)
      return
    }
    await routePrompt(runtime, chatId, userId, locale, { text, messageId })
  })

  interface MediaGroup {
    readonly files: PendingFile[]
    text: string
    readonly messageId: number
    readonly userId: number
    readonly locale: Locale
    timer?: ReturnType<typeof setTimeout>
  }
  const mediaGroups = new Map<string, MediaGroup>()

  const onMedia = async (grammyCtx: Context, file: PendingFile): Promise<void> => {
    const chatId = grammyCtx.chat?.id
    const userId = grammyCtx.from?.id
    if (chatId === undefined || userId === undefined) return
    const locale = localeOf(grammyCtx.from?.language_code)
    const message = grammyCtx.message
    if (message === undefined) return
    const questionToken = runtime.pendingQuestionChats.get(chatId)
    if (questionToken !== undefined && runtime.pendingQuestions.has(questionToken)) {
      await grammyCtx.reply(t(locale, 'questionTextOnly')).catch(() => undefined)
      return
    }
    if (runtime.pendingApprovalChats.has(chatId)) {
      await grammyCtx.reply(t(locale, 'approvalTextOnly')).catch(() => undefined)
      return
    }
    const raw = message as unknown as {
      readonly media_group_id?: string
      readonly caption?: string
      readonly message_id: number
    }
    const caption = raw.caption ?? ''
    const groupId = raw.media_group_id
    if (groupId === undefined) {
      await routePrompt(runtime, chatId, userId, locale, {
        text: caption,
        messageId: raw.message_id,
        files: [file],
      })
      return
    }
    const key = `${chatId}:${groupId}`
    let group = mediaGroups.get(key)
    if (group === undefined) {
      group = {
        files: [],
        text: caption,
        messageId: raw.message_id,
        userId,
        locale,
      }
      mediaGroups.set(key, group)
    } else if (group.text.length === 0 && caption.length > 0) {
      group.text = caption
    }
    group.files.push(file)
    if (group.timer !== undefined) clearTimeout(group.timer)
    group.timer = setTimeout(() => {
      mediaGroups.delete(key)
      const question = runtime.pendingQuestionChats.get(chatId)
      if (question !== undefined && runtime.pendingQuestions.has(question)) return
      if (runtime.pendingApprovalChats.has(chatId)) return
      void routePrompt(runtime, chatId, group.userId, group.locale, {
        text: group.text,
        messageId: group.messageId,
        files: group.files,
      }).catch((error: unknown) => {
        logger.error('media-prompt-failed', messageOf(error), { chatId, files: group.files.length })
      })
    }, 500)
  }

  bot.on('message:document', async grammyCtx => {
    const message = grammyCtx.message
    const document = message.document
    const name = safeFileName(document.file_name, `document-${message.message_id}`)
    const mediaType = imageMediaTypeOf(document.file_name, document.mime_type)
    await onMedia(grammyCtx, {
      fileId: document.file_id,
      name,
      kind: mediaType === undefined ? 'file' : 'image',
      ...(mediaType === undefined ? {} : { mediaType }),
      ...(document.file_size === undefined ? {} : { size: document.file_size }),
    })
  })

  bot.on('message:photo', async grammyCtx => {
    const message = grammyCtx.message
    const largest = message.photo[message.photo.length - 1]
    if (largest === undefined) return
    await onMedia(grammyCtx, {
      fileId: largest.file_id,
      name: `photo-${message.message_id}.jpg`,
      kind: 'image',
      mediaType: 'image/jpeg',
      ...(largest.file_size === undefined ? {} : { size: largest.file_size }),
    })
  })

  bot.on('message:audio', async grammyCtx => {
    const message = grammyCtx.message
    const audio = message.audio
    await onMedia(grammyCtx, {
      fileId: audio.file_id,
      name: safeFileName(audio.file_name, `audio-${message.message_id}`),
      kind: 'file',
      ...(audio.file_size === undefined ? {} : { size: audio.file_size }),
    })
  })

  bot.on('message:voice', async grammyCtx => {
    const message = grammyCtx.message
    const voice = message.voice
    await onMedia(grammyCtx, {
      fileId: voice.file_id,
      name: `voice-${message.message_id}.ogg`,
      kind: 'file',
      ...(voice.file_size === undefined ? {} : { size: voice.file_size }),
    })
  })

  bot.on('message:video', async grammyCtx => {
    const message = grammyCtx.message
    const video = message.video
    await onMedia(grammyCtx, {
      fileId: video.file_id,
      name: safeFileName(video.file_name, `video-${message.message_id}.mp4`),
      kind: 'file',
      ...(video.file_size === undefined ? {} : { size: video.file_size }),
    })
  })

  bot.on('message:video_note', async grammyCtx => {
    const message = grammyCtx.message
    const videoNote = message.video_note
    await onMedia(grammyCtx, {
      fileId: videoNote.file_id,
      name: `video-note-${message.message_id}.mp4`,
      kind: 'file',
      ...(videoNote.file_size === undefined ? {} : { size: videoNote.file_size }),
    })
  })

  bot.on('message:animation', async grammyCtx => {
    const message = grammyCtx.message
    const animation = message.animation
    await onMedia(grammyCtx, {
      fileId: animation.file_id,
      name: safeFileName(animation.file_name, `animation-${message.message_id}.mp4`),
      kind: 'file',
      ...(animation.file_size === undefined ? {} : { size: animation.file_size }),
    })
  })

  bot.catch((error) => {
    logger.error('update-failed', messageOf(error.error), {
      updateId: error.ctx.update.update_id,
      ...(error.ctx.chat?.id === undefined ? {} : { chatId: error.ctx.chat.id }),
      ...(error.ctx.from?.id === undefined ? {} : { userId: error.ctx.from.id }),
    })
  })

  try {
    void sendBootGreeting(runtime).catch((error: unknown) => {
      logger.warn('greeting-failed', messageOf(error))
    })
    await installCommands(bot, logger, adminUserId)
    await startPolling(bot, logger, signal)
  } finally {
    for (const dispose of disposers) dispose()
    await store.close()
  }
}

export function apply(ctx: HarnessContext, rawConfig: unknown): void {
  const logger = createPluginLogger(ctx)
  let config: Config
  try {
    config = parseConfig(rawConfig)
  } catch (error: unknown) {
    logger.error('config-invalid', messageOf(error))
    throw error
  }

  const workspaces = ctx.get('workspaceRegistry') as WorkspaceRegistry | undefined
  if (workspaces === undefined) {
    logger.error('service-missing', 'workspaceRegistry service is unavailable')
    throw new Error('telegram-bot: workspaceRegistry service is unavailable')
  }
  const sessions = ctx.get('sessionController') as SessionController | undefined
  if (sessions === undefined) {
    logger.error('service-missing', 'sessionController service is unavailable')
    throw new Error('telegram-bot: sessionController service is unavailable')
  }
  const credentials = ctx.get('credentials') as Credentials | undefined
  if (credentials === undefined && config.botToken === undefined) {
    logger.warn('credentials-missing', 'credentials service is unavailable; set config.botToken or restore credentials')
  }

  let bot: Bot | undefined
  let controller: AbortController | undefined
  let running: Promise<void> | undefined
  let restarting: Promise<void> | undefined
  let starting = false
  let activeConfig = config

  const start = (): void => {
    if (controller !== undefined) return
    starting = true
    try {
      // Volatile fields (`adminUserId`) are references: re-read them on every
      // start so a settings save reaches the new runtime without a Host restart.
      activeConfig = parseConfig(rawConfig)
    } catch (error: unknown) {
      logger.error('config-invalid', messageOf(error))
    }
    const next = new AbortController()
    controller = next
    running = runBot(ctx, activeConfig, workspaces, sessions, credentials, logger, next.signal, value => {
      bot = value
    }).catch((error: unknown) => {
      if (!next.signal.aborted) {
        logger.error('fatal', messageOf(error))
      }
    }).finally(() => {
      if (controller === next) {
        controller = undefined
        running = undefined
      }
      starting = false
    })
  }

  const stop = async (): Promise<void> => {
    const current = controller
    if (current === undefined) return
    current.abort()
    void bot?.stop().catch(() => undefined)
    await running?.catch(() => undefined)
  }

  const restart = (): void => {
    if (restarting !== undefined) return
    restarting = (async () => {
      await stop()
      start()
    })().finally(() => {
      restarting = undefined
    })
  }

  ctx.effect(() => {
    start()
    const tokenRef = activeConfig.botTokenRef ?? 'DSH_TELEGRAM_BOT_TOKEN'
    const offCredentials = ctx.on('credentials/reference-updated', ref => {
      if (ref === tokenRef) restart()
    })
    const offSettings = ctx.on('settings/document-updated', namespace => {
      if (namespace === 'telegram-bot' && !starting) restart()
    })
    return async () => {
      offCredentials()
      offSettings()
      logger.info('stopped', 'plugin disposed')
      await stop()
      logger.close()
    }
  })
}
