/**
 * Durable chat → workspace/session bindings.
 *
 * The preferred store is the Host's `telegram_bridge` domain (JSON backend).
 * When the storage domain is unavailable the plugin keeps working with an
 * in-memory store, so a storage outage never disables the bot.
 */
import { z } from 'zod';
export interface ChatBinding {
    readonly chatId: string;
    readonly userId: number;
    readonly activeWorkspaceId?: string;
    readonly activeSessionId?: string;
    readonly locale?: 'ru' | 'en';
    readonly sound?: boolean;
    readonly updatedAt: number;
}
export declare const ChatBindingSchema: z.ZodObject<{
    chatId: z.ZodString;
    userId: z.ZodNumber;
    activeWorkspaceId: z.ZodOptional<z.ZodString>;
    activeSessionId: z.ZodOptional<z.ZodString>;
    locale: z.ZodOptional<z.ZodEnum<{
        ru: "ru";
        en: "en";
    }>>;
    sound: z.ZodOptional<z.ZodBoolean>;
    updatedAt: z.ZodNumber;
}, z.core.$strip>;
interface KvTable {
    get(key: string): ChatBinding | undefined;
    put(key: string, value: ChatBinding): Promise<void>;
    entries(): IterableIterator<[string, ChatBinding]>;
}
interface DomainHandle {
    table(name: string): KvTable;
    close(): Promise<void>;
}
interface DomainFacility {
    open(spec: {
        readonly name: string;
        readonly version: number;
        readonly invalidRecords?: 'backup-and-skip';
        readonly tables: Record<string, {
            readonly valueSchema: {
                parse(value: unknown): unknown;
            };
        }>;
    }): Promise<DomainHandle>;
}
interface Logger {
    info(event: string, message: string, fields?: Record<string, unknown>): void;
    warn(event: string, message: string, fields?: Record<string, unknown>): void;
    error(event: string, message: string, fields?: Record<string, unknown>): void;
}
export declare class BindingStore {
    private readonly logger;
    private readonly memory;
    private domain;
    private table;
    private constructor();
    static open(facility: DomainFacility | undefined, logger: Logger): Promise<BindingStore>;
    get(chatId: number | string): ChatBinding | undefined;
    set(binding: ChatBinding): Promise<void>;
    entries(): ChatBinding[];
    sessionChat(sessionId: string): string | undefined;
    close(): Promise<void>;
}
export {};
