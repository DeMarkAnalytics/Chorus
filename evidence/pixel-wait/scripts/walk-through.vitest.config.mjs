// usage, from this folder: ROOT=/path/to/the/repo ONLY=$PWD/walk-through.test.ts OUT=$PWD/out.txt npx --prefix "$ROOT" vitest run --config $PWD/walk-through.vitest.config.mjs
const root = process.env.ROOT;
export default {
  root,
  
  resolve: { alias: [{ find: '@', replacement: root + '/src' }] },
  server: { fs: { strict: false } },
  test: { globals: true, environment: 'node', include: [process.env.ONLY ?? './*.test.ts'], testTimeout: 600000, cache: false },
};
