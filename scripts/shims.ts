// Local stand-ins for Cloudflare bindings so the Worker runs under plain Node
// (tests and `npm run api`). Production uses the real D1 and R2.
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { D1Database, D1PreparedStatement, D1Result, R2Bucket, R2ObjectBody } from '../worker/env.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

class Stmt implements D1PreparedStatement {
  private readonly db: DatabaseSync;
  private readonly sql: string;
  private readonly params: SQLInputValue[];
  constructor(db: DatabaseSync, sql: string, params: SQLInputValue[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }
  bind(...values: unknown[]): D1PreparedStatement {
    return new Stmt(this.db, this.sql, values.map((p) => (p === undefined ? null : p) as SQLInputValue));
  }
  async all<T>(): Promise<D1Result<T>> {
    return { results: this.db.prepare(this.sql).all(...this.params) as T[], success: true };
  }
  async first<T>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.params) as T | undefined) ?? null;
  }
  async run(): Promise<D1Result> {
    const r = this.db.prepare(this.sql).run(...this.params);
    return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}

export interface LocalD1 extends D1Database { raw: DatabaseSync }

export function createD1(file = ':memory:'): LocalD1 {
  const db = new DatabaseSync(file);
  return { raw: db, prepare: (sql: string) => new Stmt(db, sql) };
}

export function applyMigrations(d1: LocalD1): void {
  const dir = join(root, 'migrations');
  d1.raw.exec('CREATE TABLE IF NOT EXISTS _local_migrations (name TEXT PRIMARY KEY)');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    if (d1.raw.prepare('SELECT 1 FROM _local_migrations WHERE name = ?').get(f)) continue;
    d1.raw.exec(readFileSync(join(dir, f), 'utf8'));
    d1.raw.prepare('INSERT INTO _local_migrations (name) VALUES (?)').run(f);
  }
}

export function createR2(dir: string | null = null): R2Bucket {
  const mem = new Map<string, Uint8Array<ArrayBuffer>>();
  if (dir) mkdirSync(dir, { recursive: true });
  const path = (key: string): string => join(dir!, encodeURIComponent(key));
  const toBytes = (v: ArrayBuffer | Uint8Array | string): Uint8Array<ArrayBuffer> =>
    typeof v === 'string' ? new TextEncoder().encode(v) : v instanceof Uint8Array ? new Uint8Array(v) : new Uint8Array(v.slice(0));
  return {
    async put(key, value) {
      const bytes = toBytes(value);
      if (dir) writeFileSync(path(key), bytes); else mem.set(key, bytes);
      return { key, size: bytes.byteLength };
    },
    async get(key): Promise<R2ObjectBody | null> {
      const bytes = dir ? (existsSync(path(key)) ? new Uint8Array(readFileSync(path(key))) : null) : mem.get(key) ?? null;
      if (!bytes) return null;
      return {
        size: bytes.byteLength,
        get body() { return new Response(bytes).body!; },
        arrayBuffer: async () => bytes.slice().buffer,
      };
    },
    async delete(key) {
      if (dir) { if (existsSync(path(key))) rmSync(path(key)); } else mem.delete(key);
    },
  };
}

export function loadDevVars(): Record<string, string> {
  const f = join(root, '.dev.vars');
  if (!existsSync(f)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    const m = /^\s*([A-Z_]+)\s*=\s*"?(.*?)"?\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}
