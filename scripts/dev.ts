// `npm run dev`: starts the local API (port 8787) and `next dev` (PORT, default 3000) together.
import { spawn, type ChildProcess } from 'node:child_process';
import { copyPdfjs } from './copy-pdfjs.ts';

copyPdfjs();

const port = process.env.PORT || '3000';
const env = { ...process.env, DEV_ALLOWED_ORIGIN: process.env.DEV_ALLOWED_ORIGIN ?? `http://localhost:${port}` };

const children: ChildProcess[] = [
  spawn(process.execPath, ['scripts/api-server.ts'], { stdio: 'inherit', env: { ...env, PORT: process.env.API_PORT ?? '8787' } }),
  spawn('npx', ['next', 'dev', '--port', port], { stdio: 'inherit', env, shell: process.platform === 'win32' }),
];

const stop = (): void => { for (const c of children) c.kill('SIGTERM'); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const c of children) c.on('exit', (code) => { if (code) stop(); });
console.log(`\n→ Open http://localhost:${port} (API on :${process.env.API_PORT ?? '8787'})\n`);
