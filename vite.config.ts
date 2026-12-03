import { execSync } from 'node:child_process'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// The field app (/app.html) works offline; the demo (/) stays a plain web page.
// vite-plugin-pwa only writes sw.js here. The manifest (public/app.webmanifest) and the
// registration (src/app/main.tsx) are ours, because the plugin would inject both into
// every HTML page, the demo included.

/** Shown on the Runs screen, so a tester can say which build they have. APP_BUILD overrides it (the e2e update test). */
function buildId(): string {
  if (process.env.APP_BUILD) return process.env.APP_BUILD
  if (process.env.VERCEL_GIT_COMMIT_SHA) return process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7)
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return 'dev'
  }
}

const BUILD = buildId()

/** Every built file app.html loads: its chunks, their CSS and the fonts that CSS uses. */
const appFiles = new Set<string>()
const appGraph: Plugin = {
  name: 'app-graph',
  apply: 'build',
  generateBundle(_, bundle) {
    appFiles.clear()
    const visit = (file: string) => {
      const chunk = bundle[file]
      if (appFiles.has(file) || chunk?.type !== 'chunk') return
      appFiles.add(file)
      chunk.viteMetadata?.importedCss.forEach((f) => appFiles.add(f))
      chunk.viteMetadata?.importedAssets.forEach((f) => appFiles.add(f))
      ;[...chunk.imports, ...chunk.dynamicImports].forEach(visit)
    }
    const entry = Object.values(bundle).find((c) => c.type === 'chunk' && c.isEntry && c.name === 'app')
    if (!entry) this.error('app-graph: no "app" entry chunk')
    visit(entry.fileName)
    // The build this service worker serves, so an open page can tell it's now older (src/app/update.ts).
    this.emitFile({ type: 'asset', fileName: 'app-version.json', source: JSON.stringify({ build: BUILD }) })
  },
}

/**
 * The server sync uses, from VITE_SYNC_URL and VITE_SYNC_KEY in the environment or, with `--mode sync`, in
 * .env.sync (the local Supabase). Null, sync off, unless both are set: src/app/sync/index.ts.
 */
function syncServer(mode: string) {
  const env = loadEnv(mode, process.cwd(), 'VITE_SYNC_')
  return env.VITE_SYNC_URL && env.VITE_SYNC_KEY ? { url: env.VITE_SYNC_URL, key: env.VITE_SYNC_KEY } : null
}

export default defineConfig(({ mode }) => ({
  define: { __APP_BUILD__: JSON.stringify(BUILD), __SYNC__: JSON.stringify(syncServer(mode)) },
  plugins: [
    react(),
    appGraph,
    VitePWA({
      injectRegister: null,
      manifest: false,
      workbox: {
        // Images too: the guide's drawings, or a photo swapped in for one.
        globPatterns: ['app.html', 'app.webmanifest', 'app-version.json', 'app-icon-*.png', 'favicon.svg', 'assets/*.{js,css,woff2,svg,png,jpg,jpeg,webp}'],
        // Precache only what app.html loads, so the demo's chunks and fonts stay out.
        manifestTransforms: [async (entries) => ({ manifest: entries.filter((e) => !e.url.startsWith('assets/') || appFiles.has(e.url)), warnings: [] })],
        navigateFallback: '/app.html',
        navigateFallbackAllowlist: [/^\/app\.html/],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  build: {
    // Images stay their own files, the way a photo swapped in for a drawing would be, so the offline test covers that path.
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: { index: 'index.html', app: 'app.html', bulk: 'bulk.html' },
    },
  },
  server: { port: 5102, strictPort: true },
  preview: { port: 5102, strictPort: true },
}))
