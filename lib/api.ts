// Tiny typed API client. Same-origin only; the session cookie is HttpOnly.

export class ApiError extends Error {
  readonly status: number;
  readonly data: Record<string, unknown>;
  constructor(status: number, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

/** Called on a 401 from the API: `locked` = the session went idle (app lock), otherwise it is gone (log in again). */
let onUnauthorized: (locked: boolean) => void = () => {};
export const setUnauthorizedHandler = (fn: (locked: boolean) => void): void => { onUnauthorized = fn; };

// Time of the last successful API response (the server re-issues the idle-lock cookie on each one).
let lastActivity = 0;
export const lastApiActivity = (): number => lastActivity;
/** Back from the background after more than `minutes` without API activity (or the clock moved back) → lock. */
export const idleTooLong = (last: number, now: number, minutes: number): boolean =>
  last > 0 && (now < last || now - last > minutes * 60_000);

/** Login routes answer 401 for a wrong password / failed Face ID: that is not a lost session. */
const isLoginPath = (path: string): boolean => path === '/api/login' || path.startsWith('/api/login/');

type JsonBody = Record<string, unknown>;

async function request(method: string, path: string, body?: JsonBody | Uint8Array): Promise<Response> {
  const init: RequestInit = { method, credentials: 'same-origin', headers: {} };
  const headers = init.headers as Record<string, string>;
  if (body instanceof Uint8Array) {
    init.body = body as Uint8Array<ArrayBuffer>;
    headers['content-type'] = 'application/octet-stream';
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    headers['content-type'] = 'application/json';
  }
  try {
    return await fetch(path, init);
  } catch {
    throw new ApiError(0, 'You seem to be offline');
  }
}

async function parse<T>(res: Response, path: string): Promise<T> {
  const type = res.headers.get('content-type') || '';
  const data = (type.includes('application/json') ? await res.json() : {}) as Record<string, unknown>;
  if (res.ok) lastActivity = Date.now();
  if (res.status === 401 && !isLoginPath(path)) onUnauthorized(data.locked === true);
  if (!res.ok) throw new ApiError(res.status, typeof data.error === 'string' ? data.error : `Request failed (${res.status})`, data);
  return data as T;
}

export async function api<T = Record<string, unknown>>(method: string, path: string, body?: JsonBody | Uint8Array): Promise<T> {
  return parse<T>(await request(method, path, body), path);
}

export async function getBytes(path: string): Promise<Uint8Array<ArrayBuffer>> {
  const res = await request('GET', path);
  if (!res.ok) return parse<never>(res, path);
  lastActivity = Date.now();
  return new Uint8Array(await res.arrayBuffer());
}

export const get = <T>(p: string): Promise<T> => api<T>('GET', p);
export const post = <T = Record<string, unknown>>(p: string, b: JsonBody = {}): Promise<T> => api<T>('POST', p, b);
export const put = <T = Record<string, unknown>>(p: string, b: JsonBody | Uint8Array = {}): Promise<T> => api<T>('PUT', p, b);
export const del = <T = Record<string, unknown>>(p: string): Promise<T> => api<T>('DELETE', p);
