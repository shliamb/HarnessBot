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
function messageOf(error) {
    return error instanceof Error ? error.message : String(error);
}
export class BindingStore {
    logger;
    memory = new Map();
    domain;
    table;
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
                    tables: { chats: { valueSchema: ChatBindingSchema } },
                });
                store.domain = domain;
                store.table = domain.table('chats');
                for (const [key, value] of store.table.entries())
                    store.memory.set(key, value);
                logger.info('state-ready', 'chat bindings loaded', { count: store.memory.size });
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
    async close() {
        const domain = this.domain;
        this.domain = undefined;
        this.table = undefined;
        if (domain !== undefined)
            await domain.close();
    }
}
