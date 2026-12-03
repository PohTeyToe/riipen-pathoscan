// The server for swap.e2e.ts: one address that serves one of three builds of the app at a time, so a test can move
// one phone from one build to another as an update or a rollback does. GET /__build?name=<build> switches it.
// Builds them first, into dist-swap/:
//   main    main's last build before sync (MAIN), from git, built with this checkout's packages;
//   normal  this checkout's build with sync off, as deployed;
//   sync    this checkout's build with sync on (`--mode sync`, the local Supabase of .env.sync or VITE_SYNC_URL).
// Run by playwright.config.ts: npx tsx e2e/swap.ts <port>.

import { execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

/** main's head when sync was built, the last build growers had without it. */
export const MAIN = '715b606'
export type Build = 'main' | 'normal' | 'sync'

const repo = fileURLToPath(new URL('..', import.meta.url))
/** Where the three builds are, each in a folder of its name. */
export const out = join(repo, 'dist-swap')
const quiet = { stdio: ['ignore', 'ignore', 'inherit'] as ('ignore' | 'inherit')[] }

function build() {
  rmSync(out, { recursive: true, force: true })
  const { VITE_SYNC_URL: _, VITE_SYNC_KEY: __, ...normalEnv } = process.env
  const source = mkdtempSync(join(tmpdir(), 'pathoscan-main-'))
  try {
    execSync(`git archive ${MAIN} | tar -x -C ${source}`, { cwd: repo, ...quiet })
    symlinkSync(join(repo, 'node_modules'), join(source, 'node_modules'))
    execSync(`npx vite build --emptyOutDir --outDir ${join(out, 'main')}`, { cwd: source, env: { ...normalEnv, APP_BUILD: `main-${MAIN}` }, ...quiet })
  } finally {
    rmSync(source, { recursive: true, force: true })
  }
  execSync(`npx vite build --outDir ${join(out, 'normal')}`, { cwd: repo, env: { ...normalEnv, APP_BUILD: 'swap-normal' }, ...quiet })
  execSync(`npx vite build --mode sync --outDir ${join(out, 'sync')}`, { cwd: repo, env: { ...process.env, APP_BUILD: 'swap-sync' }, ...quiet })
}

const types: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
}

function serve(port: number) {
  let current: Build = 'main'
  createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname === '/__build') {
      const name = url.searchParams.get('name')
      if (name === 'main' || name === 'normal' || name === 'sync') current = name
      return res.end(current)
    }
    const root = join(out, current)
    const file = normalize(join(root, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)))
    if (!file.startsWith(root + '/')) return res.writeHead(403).end()
    let body: Buffer
    try {
      body = readFileSync(file)
    } catch {
      return res.writeHead(404).end()
    }
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body)
  }).listen(port, 'localhost')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  build()
  serve(Number(process.argv[2]))
}
