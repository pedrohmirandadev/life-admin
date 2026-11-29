// `npm run dev`: starts the local API (port 8787) and `next dev` (port 3000) together.
import { spawn, type ChildProcess } from 'node:child_process';

const children: ChildProcess[] = [
  spawn(process.execPath, ['scripts/api-server.ts'], { stdio: 'inherit' }),
  spawn('npx', ['next', 'dev', '--port', '3000'], { stdio: 'inherit', shell: process.platform === 'win32' }),
];

const stop = (): void => { for (const c of children) c.kill('SIGTERM'); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const c of children) c.on('exit', (code) => { if (code) stop(); });
console.log('\n→ Open http://localhost:3000 (API on :8787)\n');
