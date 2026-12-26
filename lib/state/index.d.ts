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
/**
 * Delivery cursor for "the last assistant answer already shown in this chat".
 *
 * Only the session event `seq` is stored, never the answer text: the marker is
 * a few dozen bytes per session and the Telegram message itself stays the
 * source of the visible text. The table is capped, so opening many sessions
 * over time does not grow the JSON file without bound.
 */
export interface DeliveryRecord {
    readonly chatId: string;
    readonly sessionId: string;
    readonly seq: number;
    readonly at: number;
}
export declare const DeliverySchema: z.ZodObject<{
    chatId: z.ZodString;
    sessionId: z.ZodString;
    seq: z.ZodNumber;
    at: z.ZodNumber;
}, z.core.$strip>;
/**
 * Delivery progress for files the agent declared with `present`.
 *
 * `seq` is the last fully delivered `deliverables/presented` event. While an
 * event is being sent, `pendingSeq` names it and `pendingFiles` records the
 * file indexes already sent, so a partial failure retries only the remaining
 * files instead of duplicating the delivered ones.
 */
export interface DeliverableRecord {
    readonly chatId: string;
    readonly sessionId: string;
    readonly seq: number;
    readonly pendingSeq?: number;
    readonly pendingFiles?: readonly number[];
    readonly at: number;
}
export declare const DeliverableSchema: z.ZodObject<{
    chatId: z.ZodString;
    sessionId: z.ZodString;
    seq: z.ZodNumber;
    pendingSeq: z.ZodOptional<z.ZodNumber>;
    pendingFiles: z.ZodOptional<z.ZodArray<z.ZodNumber>>;
    at: z.ZodNumber;
}, z.core.$strip>;
export interface DeliverableProgress {
    readonly seq: number;
    readonly pendingSeq?: number;
    readonly pendingFiles?: readonly number[];
}
interface KvTable<T> {
    get(key: string): T | undefined;
    put(key: string, value: T): Promise<void>;
    delete(key: string): Promise<boolean>;
    entries(): IterableIterator<[string, T]>;
}
interface DomainHandle {
    table<T>(name: string): KvTable<T>;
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
    private readonly delivery;
    private readonly deliverables;
    private domain;
    private table;
    private deliveryTable;
    private deliverablesTable;
    private constructor();
    static open(facility: DomainFacility | undefined, logger: Logger): Promise<BindingStore>;
    get(chatId: number | string): ChatBinding | undefined;
    set(binding: ChatBinding): Promise<void>;
    entries(): ChatBinding[];
    sessionChat(sessionId: string): string | undefined;
    /** Seq of the last assistant answer already delivered to this chat/session. */
    deliveredSeq(chatId: number | string, sessionId: string): number | undefined;
    /** Mark one assistant answer as delivered; the record is upserted in place. */
    setDeliveredSeq(chatId: number | string, sessionId: string, seq: number): Promise<void>;
    /** Delivery progress for files presented by the agent in this chat/session. */
    deliverableRecord(chatId: number | string, sessionId: string): DeliverableRecord | undefined;
    /** Persist the current presented-file delivery progress. */
    setDeliverableProgress(chatId: number | string, sessionId: string, progress: DeliverableProgress): Promise<void>;
    private pruneDeliveries;
    private pruneDeliverables;
    close(): Promise<void>;
}
export {};
