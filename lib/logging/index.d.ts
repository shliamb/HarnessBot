/**
 * Persistent, redacted error log for the Telegram bot.
 *
 * The Host already receives every line through `ctx.logger`; this module also
 * appends structured JSONL to `$DSH_HOME/logs/telegram-bot.log` so failures can
 * be inspected later or downloaded from Telegram with `/logs`.
 */
export type LogLevel = 'info' | 'warn' | 'error';
export interface LogFields {
    readonly [key: string]: string | number | boolean | undefined;
}
export interface PluginLogger {
    readonly path: string;
    info(event: string, message: string, fields?: LogFields): void;
    warn(event: string, message: string, fields?: LogFields): void;
    error(event: string, message: string, fields?: LogFields): void;
    tail(lines: number): string;
    close(): void;
}
interface LoggerHost {
    readonly logger: {
        info(message: string): void;
        warn(message: string): void;
        error(message: string): void;
    };
}
export declare function createPluginLogger(host: LoggerHost): PluginLogger;
export {};
