import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

const pkg = (n: string) => resolve(__dirname, `packages/${n}/src/index.ts`);
export default defineConfig({
  resolve: {
    alias: {
      '@ordexhaust/domain': pkg('domain'),
      '@ordexhaust/db': pkg('db'),
      '@ordexhaust/whatsapp': pkg('whatsapp'),
      '@ordexhaust/ai': pkg('ai'),
      '@ordexhaust/core': pkg('core'),
      '@ordexhaust/runtime': pkg('runtime'),
    },
  },
  test: {
    include: ['packages/**/test/**/*.test.ts', 'apps/**/test/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 30000,
  },
});
