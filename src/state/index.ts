/**
 * Durable chat → workspace/session bindings.
 *
 * The preferred store is the Host's `telegram_bridge` domain (JSON backend).
 * When the storage domain is unavailable the plugin keeps working with an
 * in-memory store, so a storage outage never disables the bot.
 */

import { z } from 'zod'

export interface ChatBinding {
  readonly chatId: string
  readonly userId: number
  readonly activeWorkspaceId?: string
  readonly activeSessionId?: string
  readonly locale?: 'ru' | 'en'
  readonly sound?: boolean
  readonly updatedAt: number
}

export const ChatBindingSchema = z.object({
  chatId: z.string().min(1),
  userId: z.number().int().positive(),
  activeWorkspaceId: z.string().min(1).optional(),
  activeSessionId: z.string().min(1).optional(),
  locale: z.enum(['ru', 'en']).optional(),
  sound: z.boolean().optional(),
  updatedAt: z.number().int().nonnegative(),
})

interface KvTable {
  get(key: string): ChatBinding | undefined
  put(key: string, value: ChatBinding): Promise<void>
  entries(): IterableIterator<[string, ChatBinding]>
}

interface DomainHandle {
  table(name: string): KvTable
  close(): Promise<void>
}

interface DomainFacility {
  open(spec: {
    readonly name: string
    readonly version: number
    readonly invalidRecords?: 'backup-and-skip'
    readonly tables: Record<string, { readonly valueSchema: { parse(value: unknown): unknown } }>
  }): Promise<DomainHandle>
}

interface Logger {
  info(event: string, message: string, fields?: Record<string, unknown>): void
  warn(event: string, message: string, fields?: Record<string, unknown>): void
  error(event: string, message: string, fields?: Record<string, unknown>): void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class BindingStore {
  private readonly memory = new Map<string, ChatBinding>()
  private domain: DomainHandle | undefined
  private table: KvTable | undefined

  private constructor(private readonly logger: Logger) {}

  static async open(facility: DomainFacility | undefined, logger: Logger): Promise<BindingStore> {
    const store = new BindingStore(logger)
    if (facility === undefined) {
      logger.warn('state-unavailable', 'storageDomain is unavailable; using memory-only bindings')
      return store
    }
    let lastError: unknown
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try {
        const domain = await facility.open({
          name: 'telegram_bridge',
          version: 1,
          invalidRecords: 'backup-and-skip',
          tables: { chats: { valueSchema: ChatBindingSchema } },
        })
        store.domain = domain
        store.table = domain.table('chats')
        for (const [key, value] of store.table.entries()) store.memory.set(key, value)
        logger.info('state-ready', 'chat bindings loaded', { count: store.memory.size })
        return store
      } catch (error: unknown) {
        lastError = error
        // HMR can mount the new runtime before the previous disposer closes the
        // same domain; retry briefly so bindings survive a reload.
        if (!messageOf(error).includes('already open') || attempt === 29) break
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
    logger.warn('state-open-failed', `storage domain open failed: ${messageOf(lastError)}; using memory-only bindings`)
    return store
  }

  get(chatId: number | string): ChatBinding | undefined {
    return this.memory.get(String(chatId))
  }

  async set(binding: ChatBinding): Promise<void> {
    this.memory.set(binding.chatId, binding)
    if (this.table === undefined) return
    try {
      await this.table.put(binding.chatId, binding)
    } catch (error: unknown) {
      this.logger.error('state-write-failed', messageOf(error), { chatId: binding.chatId })
    }
  }

  entries(): ChatBinding[] {
    return [...this.memory.values()]
  }

  sessionChat(sessionId: string): string | undefined {
    for (const binding of this.memory.values()) {
      if (binding.activeSessionId === sessionId) return binding.chatId
    }
    return undefined
  }

  async close(): Promise<void> {
    const domain = this.domain
    this.domain = undefined
    this.table = undefined
    if (domain !== undefined) await domain.close()
  }
}
