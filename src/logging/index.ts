/**
 * Persistent, redacted error log for the Telegram bot.
 *
 * The Host already receives every line through `ctx.logger`; this module also
 * appends structured JSONL to `$DSH_HOME/logs/telegram-bot.log` so failures can
 * be inspected later or downloaded from Telegram with `/logs`.
 */

import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export type LogLevel = 'info' | 'warn' | 'error'

export interface LogFields {
  readonly [key: string]: string | number | boolean | undefined
}

export interface PluginLogger {
  readonly path: string
  info(event: string, message: string, fields?: LogFields): void
  warn(event: string, message: string, fields?: LogFields): void
  error(event: string, message: string, fields?: LogFields): void
  tail(lines: number): string
  close(): void
}

interface LoggerHost {
  readonly logger: {
    info(message: string): void
    warn(message: string): void
    error(message: string): void
  }
}

const MAX_BYTES = 2 * 1024 * 1024
const KEEP = 3
const TOKEN_RE = /\b\d{6,}:[A-Za-z0-9_-]{30,}\b/g

function redact(value: string): string {
  return value.replace(TOKEN_RE, '<redacted-token>')
}

function logPath(): string {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'logs', 'telegram-bot.log')
}

function rotate(path: string): void {
  for (let index = KEEP - 1; index >= 1; index -= 1) {
    const from = `${path}.${index}`
    if (!existsSync(from)) continue
    const to = `${path}.${index + 1}`
    if (index === KEEP - 1) rmSync(to, { force: true })
    renameSync(from, to)
  }
  if (existsSync(path)) renameSync(path, `${path}.1`)
}

export function createPluginLogger(host: LoggerHost): PluginLogger {
  const path = logPath()
  let bytes = 0
  let fileOk = true

  try {
    mkdirSync(dirname(path), { recursive: true })
    if (!existsSync(path)) writeFileSync(path, '', { mode: 0o600 })
    chmodSync(path, 0o600)
    bytes = statSync(path).size
    if (bytes > MAX_BYTES) {
      rotate(path)
      bytes = 0
    }
  } catch {
    fileOk = false
  }

  const write = (level: LogLevel, event: string, message: string, fields?: LogFields): void => {
    const text = redact(message)
    const line = `${JSON.stringify({
      time: new Date().toISOString(),
      level,
      scope: 'telegram-bot',
      event,
      message: text,
      ...fields,
    })}\n`
    const mirror = `[telegram-bot] ${event}: ${text}`
    try {
      if (level === 'error') host.logger.error(mirror)
      else if (level === 'warn') host.logger.warn(mirror)
      else host.logger.info(mirror)
    } catch {
      // A broken Host logger must not break Telegram handling.
    }
    if (!fileOk) return
    try {
      if (bytes + Buffer.byteLength(line) > MAX_BYTES) {
        rotate(path)
        bytes = 0
      }
      appendFileSync(path, line, { mode: 0o600 })
      bytes += Buffer.byteLength(line)
    } catch {
      fileOk = false
    }
  }

  return {
    path,
    info: (event, message, fields) => write('info', event, message, fields),
    warn: (event, message, fields) => write('warn', event, message, fields),
    error: (event, message, fields) => write('error', event, message, fields),
    tail: (lines) => {
      try {
        if (!existsSync(path)) return ''
        const data = readFileSync(path, 'utf8').trimEnd().split('\n')
        return data.slice(-Math.max(1, lines)).join('\n')
      } catch {
        return ''
      }
    },
    close: () => undefined,
  }
}
