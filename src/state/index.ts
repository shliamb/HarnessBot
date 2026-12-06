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

/**
 * Delivery cursor for "the last assistant answer already shown in this chat".
 *
 * Only the session event `seq` is stored, never the answer text: the marker is
 * a few dozen bytes per session and the Telegram message itself stays the
 * source of the visible text. The table is capped, so opening many sessions
 * over time does not grow the JSON file without bound.
 */
export interface DeliveryRecord {
  readonly chatId: string
  readonly sessionId: string
  readonly seq: number
  readonly at: number
}

export const DeliverySchema = z.object({
  chatId: z.string().min(1),
  sessionId: z.string().min(1),
  seq: z.number().int().nonnegative(),
  at: z.number().int().nonnegative(),
})

const DELIVERY_LIMIT = 500

function deliveryKey(chatId: string | number, sessionId: string): string {
  return `${String(chatId)}:${sessionId}`
}

interface KvTable<T> {
  get(key: string): T | undefined
  put(key: string, value: T): Promise<void>
  delete(key: string): Promise<boolean>
  entries(): IterableIterator<[string, T]>
}

interface DomainHandle {
  table<T>(name: string): KvTable<T>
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
  private readonly delivery = new Map<string, DeliveryRecord>()
  private domain: DomainHandle | undefined
  private table: KvTable<ChatBinding> | undefined
  private deliveryTable: KvTable<DeliveryRecord> | undefined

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
          tables: {
            chats: { valueSchema: ChatBindingSchema },
            delivered: { valueSchema: DeliverySchema },
          },
        })
        store.domain = domain
        store.table = domain.table<ChatBinding>('chats')
        store.deliveryTable = domain.table<DeliveryRecord>('delivered')
        for (const [key, value] of store.table.entries()) store.memory.set(key, value)
        for (const [key, value] of store.deliveryTable.entries()) store.delivery.set(key, value)
        store.pruneDeliveries()
        logger.info('state-ready', 'chat bindings loaded', {
          count: store.memory.size,
          delivered: store.delivery.size,
        })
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

  /** Seq of the last assistant answer already delivered to this chat/session. */
  deliveredSeq(chatId: number | string, sessionId: string): number | undefined {
    return this.delivery.get(deliveryKey(chatId, sessionId))?.seq
  }

  /** Mark one assistant answer as delivered; the record is upserted in place. */
  async setDeliveredSeq(chatId: number | string, sessionId: string, seq: number): Promise<void> {
    const key = deliveryKey(chatId, sessionId)
    const record: DeliveryRecord = {
      chatId: String(chatId),
      sessionId,
      seq,
      at: Date.now(),
    }
    this.delivery.set(key, record)
    this.pruneDeliveries()
    if (this.deliveryTable === undefined) return
    try {
      await this.deliveryTable.put(key, record)
    } catch (error: unknown) {
      this.logger.error('state-write-failed', messageOf(error), { chatId: record.chatId, table: 'delivered' })
    }
  }

  private pruneDeliveries(): void {
    if (this.delivery.size <= DELIVERY_LIMIT) return
    const oldest = [...this.delivery.entries()]
      .sort((left, right) => left[1].at - right[1].at)
      .slice(0, this.delivery.size - DELIVERY_LIMIT)
    for (const [key] of oldest) {
      this.delivery.delete(key)
      if (this.deliveryTable === undefined) continue
      void this.deliveryTable.delete(key).catch((error: unknown) => {
        this.logger.warn('state-prune-failed', messageOf(error), { table: 'delivered' })
      })
    }
  }

  async close(): Promise<void> {
    const domain = this.domain
    this.domain = undefined
    this.table = undefined
    this.deliveryTable = undefined
    if (domain !== undefined) await domain.close()
  }
}
