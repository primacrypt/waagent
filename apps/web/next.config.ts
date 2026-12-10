import type { NextConfig } from 'next';

// /api is proxied to the API. Behind nginx in production, nginx routes /api first,
// so this rewrite only matters for local runs and for setups without nginx.
const api = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
const config: NextConfig = {
  output: 'standalone',
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${api}/:path*` }];
  },
};
export default config;
