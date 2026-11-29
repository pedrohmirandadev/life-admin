export class HttpError extends Error {
  readonly status: number;
  readonly details?: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (msg: string, details?: unknown): HttpError => new HttpError(400, msg, details);
export const notFound = (msg = 'Not found'): HttpError => new HttpError(404, msg);

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, ...headers },
  });
}

export function withSecurityHeaders(res: Response): Response {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!h.has(k)) h.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

export type Body = Record<string, unknown>;

export async function readJson(request: Request, maxBytes = 1_000_000): Promise<Body> {
  const type = request.headers.get('content-type') || '';
  if (!type.includes('application/json')) throw new HttpError(415, 'Send JSON (content-type: application/json)');
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'Body too large');
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw badRequest('Body must be a JSON object');
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw badRequest('Body must be a JSON object');
  return v as Body;
}

// ---- validators --------------------------------------------------------------
interface StrOpts { required?: boolean; max?: number; allowEmpty?: boolean }

export function str(obj: Body, key: string, opts: StrOpts & { required: false }): string | null;
export function str(obj: Body, key: string, opts?: StrOpts): string;
export function str(obj: Body, key: string, { required = true, max = 500, allowEmpty = false }: StrOpts = {}): string | null {
  const v = obj[key];
  if (v === undefined || v === null || (v === '' && !allowEmpty)) {
    if (required) throw badRequest(`${key} is required`);
    return null;
  }
  if (typeof v !== 'string') throw badRequest(`${key} must be text`);
  const t = v.trim();
  if (t.length > max) throw badRequest(`${key} is too long (max ${max})`);
  if (!t && required && !allowEmpty) throw badRequest(`${key} is required`);
  return t;
}

interface IntOpts { required?: boolean; min?: number; max?: number }

export function int(obj: Body, key: string, opts: IntOpts & { required: false }): number | null;
export function int(obj: Body, key: string, opts?: IntOpts): number;
export function int(obj: Body, key: string, { required = true, min = -Number.MAX_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER }: IntOpts = {}): number | null {
  const v = obj[key];
  if (v === undefined || v === null || v === '') {
    if (required) throw badRequest(`${key} is required`);
    return null;
  }
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) {
    throw badRequest(`${key} must be a whole number between ${min} and ${max}`);
  }
  return v;
}

export function oneOf<T extends string>(obj: Body, key: string, values: readonly T[], opts: { required: false }): T | null;
export function oneOf<T extends string>(obj: Body, key: string, values: readonly T[], opts?: { required?: boolean }): T;
export function oneOf<T extends string>(obj: Body, key: string, values: readonly T[], { required = true }: { required?: boolean } = {}): T | null {
  const v = obj[key];
  if (v === undefined || v === null) {
    if (required) throw badRequest(`${key} is required`);
    return null;
  }
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) throw badRequest(`${key} must be one of: ${values.join(', ')}`);
  return v as T;
}

export function bool(obj: Body, key: string, def = false): boolean {
  const v = obj[key];
  if (v === undefined || v === null) return def;
  if (typeof v !== 'boolean') throw badRequest(`${key} must be true or false`);
  return v;
}
