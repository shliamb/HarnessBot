/**
 * Durable chat → workspace/session bindings.
 *
 * The preferred store is the Host's `telegram_bridge` domain (JSON backend).
 * When the storage domain is unavailable the plugin keeps working with an
 * in-memory store, so a storage outage never disables the bot.
 */
import { z } from 'zod';
export const ChatBindingSchema = z.object({
    chatId: z.string().min(1),
    userId: z.number().int().positive(),
    activeWorkspaceId: z.string().min(1).optional(),
    activeSessionId: z.string().min(1).optional(),
    locale: z.enum(['ru', 'en']).optional(),
    sound: z.boolean().optional(),
    updatedAt: z.number().int().nonnegative(),
});
export const DeliverySchema = z.object({
    chatId: z.string().min(1),
    sessionId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    at: z.number().int().nonnegative(),
});
export const DeliverableSchema = z.object({
    chatId: z.string().min(1),
    sessionId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    pendingSeq: z.number().int().nonnegative().optional(),
    pendingFiles: z.array(z.number().int().nonnegative()).optional(),
    at: z.number().int().nonnegative(),
});
const DELIVERY_LIMIT = 500;
function deliveryKey(chatId, sessionId) {
    return `${String(chatId)}:${sessionId}`;
}
function messageOf(error) {
    return error instanceof Error ? error.message : String(error);
}
export class BindingStore {
    logger;
    memory = new Map();
    delivery = new Map();
    deliverables = new Map();
    domain;
    table;
    deliveryTable;
    deliverablesTable;
    constructor(logger) {
        this.logger = logger;
    }
    static async open(facility, logger) {
        const store = new BindingStore(logger);
        if (facility === undefined) {
            logger.warn('state-unavailable', 'storageDomain is unavailable; using memory-only bindings');
            return store;
        }
        let lastError;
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
                });
                store.domain = domain;
                store.table = domain.table('chats');
                store.deliveryTable = domain.table('delivered');
                store.deliverablesTable = domain.table('deliverables');
                for (const [key, value] of store.table.entries())
                    store.memory.set(key, value);
                for (const [key, value] of store.deliveryTable.entries())
                    store.delivery.set(key, value);
                for (const [key, value] of store.deliverablesTable.entries())
                    store.deliverables.set(key, value);
                store.pruneDeliveries();
                store.pruneDeliverables();
                logger.info('state-ready', 'chat bindings loaded', {
                    count: store.memory.size,
                    delivered: store.delivery.size,
                    deliverables: store.deliverables.size,
                });
                return store;
            }
            catch (error) {
                lastError = error;
                // HMR can mount the new runtime before the previous disposer closes the
                // same domain; retry briefly so bindings survive a reload.
                if (!messageOf(error).includes('already open') || attempt === 29)
                    break;
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }
        logger.warn('state-open-failed', `storage domain open failed: ${messageOf(lastError)}; using memory-only bindings`);
        return store;
    }
    get(chatId) {
        return this.memory.get(String(chatId));
    }
    async set(binding) {
        this.memory.set(binding.chatId, binding);
        if (this.table === undefined)
            return;
        try {
            await this.table.put(binding.chatId, binding);
        }
        catch (error) {
            this.logger.error('state-write-failed', messageOf(error), { chatId: binding.chatId });
        }
    }
    entries() {
        return [...this.memory.values()];
    }
    sessionChat(sessionId) {
        for (const binding of this.memory.values()) {
            if (binding.activeSessionId === sessionId)
                return binding.chatId;
        }
        return undefined;
    }
    /** Seq of the last assistant answer already delivered to this chat/session. */
    deliveredSeq(chatId, sessionId) {
        return this.delivery.get(deliveryKey(chatId, sessionId))?.seq;
    }
    /** Mark one assistant answer as delivered; the record is upserted in place. */
    async setDeliveredSeq(chatId, sessionId, seq) {
        const key = deliveryKey(chatId, sessionId);
        const record = {
            chatId: String(chatId),
            sessionId,
            seq,
            at: Date.now(),
        };
        this.delivery.set(key, record);
        this.pruneDeliveries();
        if (this.deliveryTable === undefined)
            return;
        try {
            await this.deliveryTable.put(key, record);
        }
        catch (error) {
            this.logger.error('state-write-failed', messageOf(error), { chatId: record.chatId, table: 'delivered' });
        }
    }
    /** Delivery progress for files presented by the agent in this chat/session. */
    deliverableRecord(chatId, sessionId) {
        return this.deliverables.get(deliveryKey(chatId, sessionId));
    }
    /** Persist the current presented-file delivery progress. */
    async setDeliverableProgress(chatId, sessionId, progress) {
        const key = deliveryKey(chatId, sessionId);
        const record = {
            chatId: String(chatId),
            sessionId,
            seq: progress.seq,
            ...(progress.pendingSeq === undefined ? {} : { pendingSeq: progress.pendingSeq }),
            ...(progress.pendingFiles === undefined ? {} : { pendingFiles: [...progress.pendingFiles] }),
            at: Date.now(),
        };
        this.deliverables.set(key, record);
        this.pruneDeliverables();
        if (this.deliverablesTable === undefined)
            return;
        try {
            await this.deliverablesTable.put(key, record);
        }
        catch (error) {
            this.logger.error('state-write-failed', messageOf(error), { chatId: record.chatId, table: 'deliverables' });
        }
    }
    pruneDeliveries() {
        if (this.delivery.size <= DELIVERY_LIMIT)
            return;
        const oldest = [...this.delivery.entries()]
            .sort((left, right) => left[1].at - right[1].at)
            .slice(0, this.delivery.size - DELIVERY_LIMIT);
        for (const [key] of oldest) {
            this.delivery.delete(key);
            if (this.deliveryTable === undefined)
                continue;
            void this.deliveryTable.delete(key).catch((error) => {
                this.logger.warn('state-prune-failed', messageOf(error), { table: 'delivered' });
            });
        }
    }
    pruneDeliverables() {
        if (this.deliverables.size <= DELIVERY_LIMIT)
            return;
        const oldest = [...this.deliverables.entries()]
            .sort((left, right) => left[1].at - right[1].at)
            .slice(0, this.deliverables.size - DELIVERY_LIMIT);
        for (const [key] of oldest) {
            this.deliverables.delete(key);
            if (this.deliverablesTable === undefined)
                continue;
            void this.deliverablesTable.delete(key).catch((error) => {
                this.logger.warn('state-prune-failed', messageOf(error), { table: 'deliverables' });
            });
        }
    }
    async close() {
        const domain = this.domain;
        this.domain = undefined;
        this.table = undefined;
        this.deliveryTable = undefined;
        this.deliverablesTable = undefined;
        if (domain !== undefined)
            await domain.close();
    }
}
