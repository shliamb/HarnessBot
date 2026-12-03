import { defineConfig } from 'tsdown'

/**
 * The browser half is a DSH client-module bundle: it registers itself through
 * `window.__ModuleLoader__` and resolves every shared client package through
 * the module table. `lib/index.js` is built separately by tsc.
 */
export default defineConfig({
  entry: { client: 'src/client/index.tsx' },
  outDir: 'lib',
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  outExtensions: () => ({ js: '.js' }),
  dts: false,
  sourcemap: true,
  clean: false,
  external: [
    'react',
    'react/jsx-runtime',
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-client-store',
    '@deepseek-ai/dsh-client-ui-slots',
    '@deepseek-ai/dsh-client-ui-primitives',
    '@deepseek-ai/dsh-client-ui-settings',
    '@deepseek-ai/dsh-client-ui-plugin-manager',
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-api-remotes',
  ],
  define: {
    'process.env.NODE_ENV': '"production"',
    'import.meta.env.MODE': '"production"',
    'import.meta.env': '{"MODE":"production"}',
  },
  outputOptions: {
    entryFileNames: 'client.js',
    chunkFileNames: 'client.[name].js',
    intro: 'var module = { exports: {} }; var exports = module.exports;',
    banner: 'window.__ModuleLoader__.load({ id: "@shliamb/dsh-telegram-bot", factory: (require) => {',
    footer: 'return module.exports; } });',
  },
})
