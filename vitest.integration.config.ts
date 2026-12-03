import { defineConfig } from 'vitest/config';
import path from 'path';

// Real-database suite: no Prisma client stub, so tests talk to DATABASE_URL.
if (!process.env.DATABASE_URL) {
  process.stderr.write('[test:integration] DATABASE_URL is not set: database suites will be skipped.\n');
}

export default defineConfig({
  resolve: {
    alias: [{ find: '@', replacement: path.resolve(__dirname, './src') }],
  },
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/__tests__/**/*.pg.integration.test.ts'],
    exclude: ['node_modules', '.next', 'packages'],
    fileParallelism: false,
  },
});
