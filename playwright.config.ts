import { defineConfig, devices } from '@playwright/test'

// Builds and serves the production bundle: the service worker only exists there.
// Ports from 5112, so a running dev server on 5102 can't be picked up by mistake.
// Each project has its own build and server: the new-version test rebuilds its project's build under that
// project's server, which must not reach the other project's pages while they run.
const projects = [
  // No smooth scrolling: here a wheel or key scroll in Chromium can stall a pixel in, partway through its animation.
  { name: 'chromium', device: { ...devices['Pixel 7'], launchOptions: { args: ['--disable-smooth-scrolling'] } }, port: 5112, dist: 'dist', build: 'npm run build' },
  // An iPhone 14 in Safari: 390 x 664, the part of its screen Safari's bars leave the page.
  { name: 'webkit-iphone', device: devices['iPhone 14'], port: 5113, dist: 'dist-webkit', build: 'npx vite build --outDir dist-webkit' },
]

// Sync's tests (sync.e2e.ts) run on one build with sync on, against the local Supabase: npx supabase start first.
// Both phones load it; none of these tests rebuilds it.
const sync = { port: 5114, dist: 'dist-sync', build: 'npx vite build --mode sync --outDir dist-sync' }

// Tests that move one phone from one build to another on one address (swap.e2e.ts): e2e/swap.ts builds main's last
// build before sync, this build with sync off and this build with sync on, and serves the one a test asks for.
const swap = { port: 5115 }

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  timeout: 60_000,
  // One test at a time, the projects one after the other: beside the Chromium project on a busy machine, WebKit on
  // Windows stalls (clicks that never land, pages that never set up), while alone it passes.
  workers: 1,
  projects: [
    ...projects.map(({ name, device, port, dist }) => ({ name, testIgnore: ['sync.e2e.ts', 'swap.e2e.ts'], use: { ...device, baseURL: `http://localhost:${port}` }, metadata: { dist } })),
    ...projects.map(({ name, device }) => ({ name: `sync-${name}`, testMatch: 'sync.e2e.ts', use: { ...device, baseURL: `http://localhost:${sync.port}` }, metadata: { dist: sync.dist } })),
    ...projects.map(({ name, device }) => ({ name: `swap-${name}`, testMatch: 'swap.e2e.ts', use: { ...device, baseURL: `http://localhost:${swap.port}` } })),
  ],
  webServer: [
    ...[...projects, sync].map(({ port, dist, build }) => ({
      command: `${build} && npx vite preview --outDir ${dist} --port ${port} --strictPort`,
      url: `http://localhost:${port}/app.html`,
      reuseExistingServer: false,
      timeout: 180_000,
    })),
    { command: `npx tsx e2e/swap.ts ${swap.port}`, url: `http://localhost:${swap.port}/app.html`, reuseExistingServer: false, timeout: 300_000 },
  ],
})
