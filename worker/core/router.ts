import type { Env } from '../env.ts';
import type { Settings } from '../../shared/types.ts';

export interface Ctx {
  request: Request;
  env: Env;
  url: URL;
  params: Record<string, string>;
  settings: Settings;
}

export type Handler = (ctx: Ctx) => Promise<Response>;
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

interface Route { method: Method; re: RegExp; keys: string[]; handler: Handler }

export type Match = { handler: Handler; params: Record<string, string> } | { methodNotAllowed: true } | null;

export class Router {
  private routes: Route[] = [];

  add(method: Method, pattern: string, handler: Handler): this {
    const keys: string[] = [];
    const re = new RegExp('^' + pattern.replace(/\/:([a-zA-Z_]+)/g, (_m: string, k: string) => {
      keys.push(k);
      return '/([^/]+)';
    }) + '/?$');
    this.routes.push({ method, re, keys, handler });
    return this;
  }

  get(p: string, h: Handler): this { return this.add('GET', p, h); }
  post(p: string, h: Handler): this { return this.add('POST', p, h); }
  put(p: string, h: Handler): this { return this.add('PUT', p, h); }
  delete(p: string, h: Handler): this { return this.add('DELETE', p, h); }

  match(method: string, pathname: string): Match {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.re.exec(pathname);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method) continue;
      const params: Record<string, string> = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1] ?? ''); });
      return { handler: r.handler, params };
    }
    return pathMatched ? { methodNotAllowed: true } : null;
  }
}
