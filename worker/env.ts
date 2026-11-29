// The Cloudflare bindings this Worker uses, typed narrowly. The real D1/R2 objects satisfy
// these interfaces, and so do the Node stand-ins in scripts/shims.ts used for tests.

export interface D1Result<T = Record<string, unknown>> {
  results?: T[];
  success: boolean;
  meta?: { changes?: number; last_row_id?: number };
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
}

export interface R2ObjectBody {
  readonly body: ReadableStream;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2Bucket {
  put(key: string, value: ArrayBuffer | Uint8Array | string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
  delete(key: string): Promise<void>;
}

export interface Env {
  DB: D1Database;
  VAULT: R2Bucket;
  ASSETS?: { fetch(request: Request): Promise<Response> };
  APP_PASSWORD?: string;
  SESSION_SECRET?: string;
  /** Local development only: the Next.js dev server origin (e.g. http://localhost:3000). */
  DEV_ALLOWED_ORIGIN?: string;
}
