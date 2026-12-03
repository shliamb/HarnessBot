// Phase 0 standalone smoke test: run the built plugin without the DSH Host.
// Usage: TELEGRAM_BOT_TOKEN=... node dev/standalone.mjs
import { apply } from '../lib/index.js'

const token = process.env.TELEGRAM_BOT_TOKEN
if (token === undefined || token.length === 0) {
  console.error('TELEGRAM_BOT_TOKEN is required')
  process.exit(1)
}

const ctx = {
  logger: {
    info: message => console.log('[info]', message),
    warn: message => console.warn('[warn]', message),
    error: message => console.error('[error]', message),
  },
  get(name) {
    if (name === 'workspaceRegistry') {
      return {
        list: () => [
          { id: 'phase0', title: 'Phase 0 test workspace', path: '/tmp', sessionIds: [] },
        ],
      }
    }
    if (name === 'credentials') {
      return { resolve: async () => ({ value: token }) }
    }
    return undefined
  },
  effect(create) {
    return create()
  },
}

apply(ctx, {
  allowedUserIds: [123456789],
  botTokenRef: 'DSH_TELEGRAM_BOT_TOKEN',
})

setTimeout(() => {
  console.log('[info] standalone test finished')
  process.exit(0)
}, 15 * 60 * 1000)
