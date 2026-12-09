// `npm run api`: runs the Worker API under plain Node with a SQLite file for D1 and a folder
// for R2 — no Cloudflare account needed. `npm run dev` starts this plus `next dev`.
//   PORT=8787 node scripts/api-server.ts      (reads APP_PASSWORD / SESSION_SECRET from .dev.vars)
// With SERVE_STATIC=1 it also serves the built Next.js app from ./out (used by `npm run preview`).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle, runScheduled } from '../worker/index.ts';
import { createD1, applyMigrations, createR2, loadDevVars } from './shims.ts';
import type { Env } from '../worker/env.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.LOCAL_DATA_DIR || join(root, '.local');
mkdirSync(dataDir, { recursive: true });

const vars = { ...loadDevVars(), ...process.env };
const DB = createD1(join(dataDir, 'dev.sqlite'));
applyMigrations(DB);
const env: Env = {
  DB,
  VAULT: createR2(join(dataDir, 'r2')),
  APP_PASSWORD: vars.APP_PASSWORD,
  SESSION_SECRET: vars.SESSION_SECRET,
  DEV_ALLOWED_ORIGIN: vars.DEV_ALLOWED_ORIGIN ?? 'http://localhost:3000',
  VAPID_PUBLIC_KEY: vars.VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY: vars.VAPID_PRIVATE_KEY,
  VAPID_SUBJECT: vars.VAPID_SUBJECT,
  TMDB_API_KEY: vars.TMDB_API_KEY,
};

// Locally there is no Cron Trigger: run the hourly job (rates + notifications) on a timer.
setInterval(() => { runScheduled(env).catch(() => console.error('Hourly job failed')); }, 60 * 60 * 1000).unref();

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2',
};
const outDir = join(root, 'out');

async function serveStatic(pathname: string): Promise<Response> {
  const rel = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  const candidates = [join(outDir, rel), join(outDir, `${rel}.html`), join(outDir, rel, 'index.html')];
  for (const file of candidates) {
    if (file.startsWith(outDir) && existsSync(file) && statSync(file).isFile()) {
      return new Response(await readFile(file), { headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' } });
    }
  }
  return new Response('Not found', { status: 404 });
}

const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const url = `http://${req.headers.host}${req.url}`;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks);
  const request = new Request(url, { method: req.method, headers, body });
  const { pathname } = new URL(url);
  const response = pathname.startsWith('/api/') || pathname.startsWith('/calendar/') || !process.env.SERVE_STATIC
    ? await handle(request, env)
    : await serveStatic(pathname);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
});

const port = Number(process.env.PORT || 8787);
server.listen(port, () => {
  console.log(`Life Admin API on http://localhost:${port}${process.env.SERVE_STATIC ? ' (serving ./out too)' : ''}`);
  if (!env.APP_PASSWORD) console.log('Set APP_PASSWORD and SESSION_SECRET in .dev.vars first (see .dev.vars.example).');
});
