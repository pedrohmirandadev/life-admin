import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

// Production: a static export (./out) that the Cloudflare Worker serves next to its API.
// Development: `next dev` proxies /api and /calendar to the local API (npm run api, port 8787).
export default function config(phase: string): NextConfig {
  const base: NextConfig = { reactStrictMode: true, images: { unoptimized: true } };
  if (phase === PHASE_DEVELOPMENT_SERVER) {
    const api = process.env.API_ORIGIN ?? 'http://localhost:8787';
    return {
      ...base,
      async rewrites() {
        return [
          { source: '/api/:path*', destination: `${api}/api/:path*` },
          { source: '/calendar/:path*', destination: `${api}/calendar/:path*` },
        ];
      },
    };
  }
  return { ...base, output: 'export' };
}
