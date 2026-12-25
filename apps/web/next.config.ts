import type { NextConfig } from 'next';

// /api is proxied to the API. Behind nginx in production, nginx routes /api first,
// so this rewrite only matters for local runs and for setups without nginx.
const api = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
// NEXT_PUBLIC_BASE_PATH (mis. /wa) untuk menjalankan dashboard di subhalaman; kosong = di root.
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || undefined;
const config: NextConfig = {
  output: 'standalone',
  basePath,
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${api}/:path*` }];
  },
};
export default config;
