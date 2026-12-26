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

/**
 * Delivery progress for files the agent declared with `present`.
 *
 * `seq` is the last fully delivered `deliverables/presented` event. While an
 * event is being sent, `pendingSeq` names it and `pendingFiles` records the
 * file indexes already sent, so a partial failure retries only the remaining
 * files instead of duplicating the delivered ones.
 */
export interface DeliverableRecord {
  readonly chatId: string
  readonly sessionId: string
  readonly seq: number
  readonly pendingSeq?: number
  readonly pendingFiles?: readonly number[]
  readonly at: number
}

export const DeliverableSchema = z.object({
  chatId: z.string().min(1),
  sessionId: z.string().min(1),
  seq: z.number().int().nonnegative(),
  pendingSeq: z.number().int().nonnegative().optional(),
  pendingFiles: z.array(z.number().int().nonnegative()).optional(),
  at: z.number().int().nonnegative(),
})

export interface DeliverableProgress {
  readonly seq: number
  readonly pendingSeq?: number
  readonly pendingFiles?: readonly number[]
}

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
  private readonly deliverables = new Map<string, DeliverableRecord>()
  private domain: DomainHandle | undefined
  private table: KvTable<ChatBinding> | undefined
  private deliveryTable: KvTable<DeliveryRecord> | undefined
  private deliverablesTable: KvTable<DeliverableRecord> | undefined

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
            deliverables: { valueSchema: DeliverableSchema },
          },
        })
        store.domain = domain
        store.table = domain.table<ChatBinding>('chats')
        store.deliveryTable = domain.table<DeliveryRecord>('delivered')
        store.deliverablesTable = domain.table<DeliverableRecord>('deliverables')
        for (const [key, value] of store.table.entries()) store.memory.set(key, value)
        for (const [key, value] of store.deliveryTable.entries()) store.delivery.set(key, value)
        for (const [key, value] of store.deliverablesTable.entries()) store.deliverables.set(key, value)
        store.pruneDeliveries()
        store.pruneDeliverables()
        logger.info('state-ready', 'chat bindings loaded', {
          count: store.memory.size,
          delivered: store.delivery.size,
          deliverables: store.deliverables.size,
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

  /** Delivery progress for files presented by the agent in this chat/session. */
  deliverableRecord(chatId: number | string, sessionId: string): DeliverableRecord | undefined {
    return this.deliverables.get(deliveryKey(chatId, sessionId))
  }

  /** Persist the current presented-file delivery progress. */
  async setDeliverableProgress(
    chatId: number | string,
    sessionId: string,
    progress: DeliverableProgress,
  ): Promise<void> {
    const key = deliveryKey(chatId, sessionId)
    const record: DeliverableRecord = {
      chatId: String(chatId),
      sessionId,
      seq: progress.seq,
      ...(progress.pendingSeq === undefined ? {} : { pendingSeq: progress.pendingSeq }),
      ...(progress.pendingFiles === undefined ? {} : { pendingFiles: [...progress.pendingFiles] }),
      at: Date.now(),
    }
    this.deliverables.set(key, record)
    this.pruneDeliverables()
    if (this.deliverablesTable === undefined) return
    try {
      await this.deliverablesTable.put(key, record)
    } catch (error: unknown) {
      this.logger.error('state-write-failed', messageOf(error), { chatId: record.chatId, table: 'deliverables' })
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

  private pruneDeliverables(): void {
    if (this.deliverables.size <= DELIVERY_LIMIT) return
    const oldest = [...this.deliverables.entries()]
      .sort((left, right) => left[1].at - right[1].at)
      .slice(0, this.deliverables.size - DELIVERY_LIMIT)
    for (const [key] of oldest) {
      this.deliverables.delete(key)
      if (this.deliverablesTable === undefined) continue
      void this.deliverablesTable.delete(key).catch((error: unknown) => {
        this.logger.warn('state-prune-failed', messageOf(error), { table: 'deliverables' })
      })
    }
  }

  async close(): Promise<void> {
    const domain = this.domain
    this.domain = undefined
    this.table = undefined
    this.deliveryTable = undefined
    this.deliverablesTable = undefined
    if (domain !== undefined) await domain.close()
  }
}
