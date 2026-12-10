import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

const pkg = (n: string) => resolve(__dirname, `packages/${n}/src/index.ts`);
export default defineConfig({
  resolve: {
    alias: {
      '@nusa/domain': pkg('domain'),
      '@nusa/db': pkg('db'),
      '@nusa/whatsapp': pkg('whatsapp'),
      '@nusa/ai': pkg('ai'),
      '@nusa/core': pkg('core'),
      '@nusa/runtime': pkg('runtime'),
    },
  },
  test: {
    include: ['packages/**/test/**/*.test.ts', 'apps/**/test/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 30000,
  },
});
