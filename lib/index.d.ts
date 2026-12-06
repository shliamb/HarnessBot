/**
 * @shliamb/dsh-telegram-bot — Telegram bridge for DeepSeek Harness.
 *
 * Telegram workspace picker, text prompts into the selected DSH Session, one
 * edited progress message per Turn, and plain final text. All Host services
 * are described locally; no DSH package is imported at runtime.
 */
import z from '@deepseek-ai/schemastery';
export declare const name = "telegram-bot";
export declare const inject: string[];
interface Agent {
    readonly status: 'idle' | 'running';
    readonly session: {
        readonly id: string;
    };
    readonly ctx: {
        get(name: string): unknown;
    };
    cancel(cause: {
        kind: 'user';
    }): void;
}
type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable';
interface ApprovalRequest {
    readonly agent: Agent;
    readonly toolName: string;
    readonly callId?: string;
    readonly reason?: string;
    readonly signal?: AbortSignal;
}
interface AskQuestionOption {
    readonly label: string;
    readonly description?: string;
}
interface AskQuestionItem {
    readonly id: string;
    readonly question: string;
    readonly detail?: string;
    readonly header?: string;
    readonly options?: readonly AskQuestionOption[];
    readonly multiSelect?: boolean;
}
interface AskQuestionRequest {
    readonly questions: readonly AskQuestionItem[];
    readonly agent?: Agent;
    readonly signal?: AbortSignal;
    readonly wait?: unknown;
}
interface AskQuestionAnswerItem {
    readonly id: string;
    readonly selected: string[];
    readonly custom?: string;
}
interface AskQuestionAnswer {
    readonly answers: AskQuestionAnswerItem[];
}
interface Logger {
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
}
interface DshSession {
    readonly id: string;
    readonly header: {
        readonly origin?: 'subagent';
        readonly cwd?: string;
    };
}
interface DshSessionEvent {
    readonly type: string;
    readonly seq?: number;
    readonly data: Record<string, unknown>;
}
interface ListenerOptions {
    /** Add this listener ahead of listeners registered earlier for the event. */
    prepend?: boolean;
}
interface HarnessContext {
    readonly logger: Logger;
    get(name: string): unknown;
    effect(create: () => void | (() => void | Promise<void>)): unknown;
    on(event: 'session/event', listener: (session: DshSession, event: DshSessionEvent) => void): () => void;
    on(event: 'credentials/reference-updated', listener: (ref: string) => void): () => void;
    on(event: 'settings/document-updated', listener: (namespace: string, revision: number) => void): () => void;
    on(event: 'approval/request', listener: (request: ApprovalRequest, next: () => Promise<ApprovalOutcome>) => Promise<ApprovalOutcome>, options?: ListenerOptions): () => void;
    on(event: 'user-questions/request', listener: (request: AskQuestionRequest, next: () => Promise<AskQuestionAnswer>) => Promise<AskQuestionAnswer>, options?: ListenerOptions): () => void;
}
/**
 * Loader/settings schema. Only `adminUserId` is volatile: it is the one field
 * the Telegram settings page reads back. The bot token lives in credentials and
 * never rides a settings response.
 */
export declare const Config: z<Schemastery.ObjectS<NoInfer<{
    adminUserId: z<number, number, "volatile">;
    allowedUserIds: z<number[], number[], "defined">;
    botTokenRef: z<string, string, "defined">;
    botToken: z<string, string, "plain">;
    apiRoot: z<string, string, "plain">;
    lowBalanceUsd: z<number, number, "defined">;
    rich: z<boolean, boolean, "defined">;
}>>, Schemastery.ObjectT<NoInfer<{
    adminUserId: z<number, number, "volatile">;
    allowedUserIds: z<number[], number[], "defined">;
    botTokenRef: z<string, string, "defined">;
    botToken: z<string, string, "plain">;
    apiRoot: z<string, string, "plain">;
    lowBalanceUsd: z<number, number, "defined">;
    rich: z<boolean, boolean, "defined">;
}>>, "plain">;
export declare function apply(ctx: HarnessContext, rawConfig: unknown): void;
export {};
