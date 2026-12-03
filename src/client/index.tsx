/** Browser settings page for the Telegram bridge bundle. */
import { useEffect, useId, useState, useSyncExternalStore, type ReactElement } from 'react'
import { Button, SettingsSecretField, SettingsValueField } from '@deepseek-ai/dsh-client-ui-primitives'
import { NS, en, ru } from './locales.ts'

const TOKEN_REF = 'DSH_TELEGRAM_BOT_TOKEN'
const CONFIG_NS = 'telegram-bot'

interface RemoteFailure {
  readonly message?: string
}

type RemoteResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error?: RemoteFailure }

interface CredentialView {
  readonly configured: boolean
  readonly writable: boolean
}

interface CredentialsRemote {
  describe(refs: string[]): Promise<RemoteResult<Record<string, CredentialView>>>
  set(ref: string, value: string): Promise<RemoteResult<void>>
  unset(ref: string): Promise<RemoteResult<void>>
}

interface TelegramConfig {
  readonly adminUserId?: number
}

interface ConfigSnapshot<T> {
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly value: T | undefined
  readonly writable: boolean
}

interface ConfigForm<T> {
  getSnapshot(): ConfigSnapshot<T>
  subscribe(listener: () => void): () => void
  set(field: string, value: unknown): Promise<boolean>
  unset(field: string): Promise<boolean>
}

interface ClientContext {
  readonly slots: {
    inject(name: string, register: () => () => void): () => void
    register(
      options: Record<string, unknown>,
      component: (props: any) => ReactElement | null,
    ): () => void
  }
  readonly locale: {
    register(namespace: string, dictionaries: Record<string, Record<string, string>>): () => void
    bind(namespace: string): (key: string) => string
  }
  readonly remote: {
    readonly credentials: CredentialsRemote
    $on(event: 'credentials/reference-updated', listener: (ref: string) => void): () => void
  }
  readonly configForms: {
    get<T>(namespace: string): ConfigForm<T>
  }
  effect(create: () => void | (() => void), label?: string): unknown
  readonly logger: {
    warn(message: string): void
  }
}

export interface TelegramSettingsProps {
  readonly view?: 'summary' | 'page'
  readonly ctx: ClientContext
  readonly configForm: ConfigForm<TelegramConfig>
  readonly t: (key: string) => string
}

interface PluginDetailSubject {
  readonly kind?: string
  readonly pkg?: { readonly name?: string }
}

interface TelegramConfigureActionProps {
  readonly subject?: PluginDetailSubject
  readonly t: (key: string) => string
}

/** Head action on the bundle page: jump to the configuration block at its bottom. */
function TelegramConfigureAction(props: TelegramConfigureActionProps): ReactElement | null {
  if (props.subject?.kind !== 'bundle' || props.subject.pkg?.name !== '@shliamb/dsh-telegram-bot') return null
  return (
    <Button
      variant="outline"
      onClick={() => {
        document.querySelector('[data-plugin-config]')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }}
    >
      {props.t('configure')}
    </Button>
  )
}

/** Render the token + admin ID form inside the plugin's Plugins-tab detail page. */
function TelegramSettings(props: TelegramSettingsProps): ReactElement | null {
  const { ctx, configForm, t } = props
  if (props.view !== undefined && props.view !== 'page') return null
  const tokenId = useId()
  const adminId = useId()
  const snapshot = useSyncExternalStore(
    listener => configForm.subscribe(listener),
    () => configForm.getSnapshot(),
  )
  const currentAdmin = snapshot.value?.adminUserId
  const [adminDraft, setAdminDraft] = useState(currentAdmin === undefined ? '' : String(currentAdmin))
  const [tokenDraft, setTokenDraft] = useState('')
  const [credential, setCredential] = useState<CredentialView | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | undefined>(undefined)

  useEffect(() => {
    setAdminDraft(currentAdmin === undefined ? '' : String(currentAdmin))
  }, [currentAdmin])

  useEffect(() => {
    let disposed = false
    let sequence = 0
    const refresh = async (): Promise<void> => {
      const current = ++sequence
      try {
        const result = await ctx.remote.credentials.describe([TOKEN_REF])
        if (disposed || current !== sequence) return
        if (result.ok) setCredential(result.value[TOKEN_REF])
        else setNotice(t('saveFailed'))
      } catch {
        if (!disposed && current === sequence) setNotice(t('saveFailed'))
      }
    }
    void refresh()
    const off = ctx.remote.$on('credentials/reference-updated', ref => {
      if (ref === TOKEN_REF) void refresh()
    })
    return () => {
      disposed = true
      off()
    }
  }, [ctx, t])

  const unavailable = snapshot.status === 'unavailable'
  const loading = snapshot.status === 'loading'
  const tokenWritable = credential?.writable !== false
  const adminWritable = snapshot.writable !== false
  const tokenDisabled = busy || !tokenWritable
  const adminDisabled = busy || loading || unavailable || !adminWritable

  const save = async (): Promise<void> => {
    const adminText = adminDraft.trim()
    let admin: number | undefined
    if (adminText.length > 0) {
      admin = Number(adminText)
      if (!Number.isSafeInteger(admin) || admin <= 0) {
        setNotice(t('invalidAdmin'))
        return
      }
    }
    const token = tokenDraft.trim()
    setBusy(true)
    setNotice(undefined)
    try {
      if (token.length > 0 && tokenWritable) {
        const result = await ctx.remote.credentials.set(TOKEN_REF, token)
        if (!result.ok) {
          setNotice(t('saveFailed'))
          return
        }
        setTokenDraft('')
        setCredential({ configured: true, writable: true })
      }
      if (admin !== undefined && admin !== currentAdmin) {
        if (!await configForm.set('adminUserId', admin)) {
          setNotice(t('saveFailed'))
          return
        }
      }
      setNotice(t('saved'))
    } catch (error) {
      ctx.logger.warn(`telegram-bot settings save failed: ${String(error)}`)
      setNotice(t('saveFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ display: 'grid', gap: '16px', maxWidth: '640px' }}>
      <p style={{ margin: 0, opacity: 0.78 }}>{t('intro')}</p>
      {loading ? <p style={{ margin: 0, opacity: 0.7 }}>{t('loading')}</p> : null}
      {unavailable ? <p style={{ margin: 0, color: 'var(--dsh-color-danger, #d9534f)' }}>{t('unavailable')}</p> : null}
      <SettingsSecretField
        id={tokenId}
        label={t('token')}
        hint={t('tokenHint')}
        text={tokenDraft}
        configured={credential?.configured === true}
        stateLabel={credential?.configured === true ? t('tokenConfigured') : t('tokenMissing')}
        disabled={tokenDisabled}
        onEdit={setTokenDraft}
      />
      <SettingsValueField
        id={adminId}
        label={t('admin')}
        hint={t('adminHint')}
        placeholder={t('adminPlaceholder')}
        numeric
        text={adminDraft}
        overridden={false}
        invalid={false}
        overriddenLabel=""
        resetLabel=""
        invalidLabel={t('invalidAdmin')}
        disabled={adminDisabled}
        onEdit={setAdminDraft}
        onReset={() => { setAdminDraft('') }}
      />
      <div>
        <Button variant="primary" disabled={busy} onClick={() => { void save() }}>
          {busy ? t('saving') : t('save')}
        </Button>
      </div>
      {notice === undefined ? null : <p role="status" style={{ margin: 0, opacity: 0.85 }}>{notice}</p>}
    </div>
  )
}

/** Client plugin name. */
export const name = 'telegram-bot-settings'

/** Services needed to mount the Plugins-tab configuration page. */
export const inject = ['slots', 'locale', 'remote', 'remote.credentials', 'configForms']

/** Register the browser page for the bundle's Plugins-tab detail view. */
export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { ru, en }), 'telegram-bot settings locale')
  const form = ctx.configForms.get<TelegramConfig>(CONFIG_NS)
  const inject = (): { ctx: ClientContext; configForm: ConfigForm<TelegramConfig>; t: (key: string) => string } => ({ ctx, configForm: form, t })
  // Bundle-level section plus a row-level configure page: the latter is the
  // discoverable gear on the `telegram-bot` row and opens the form alone,
  // without the README above it.
  ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: '@shliamb/dsh-telegram-bot',
    locale: NS,
    inject,
  }, TelegramSettings)), 'telegram-bot bundle settings')
  ctx.effect(() => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
    name: 'plugins.row.config',
    key: '@shliamb/dsh-telegram-bot#telegram-bot',
    locale: NS,
    inject,
  }, TelegramSettings)), 'telegram-bot row settings')
  ctx.effect(() => ctx.slots.inject('plugins.detail.actions', () => ctx.slots.register({
    name: 'plugins.detail.actions',
    id: 'telegram-bot-configure',
    order: 10,
    locale: NS,
  }, TelegramConfigureAction)), 'telegram-bot configure action')
}
