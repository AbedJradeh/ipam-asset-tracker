import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
    // Each integration file boots its own in-process Postgres; keep files isolated but run them in parallel.
    pool: 'forks',
    // A shared real Postgres (TEST_DATABASE_URL) is reset per file, so files must run one at a time.
    fileParallelism: !process.env.TEST_DATABASE_URL,
    testTimeout: 20_000,
    hookTimeout: 60_000,
    coverage: { provider: 'v8', include: ['src/**'], exclude: ['src/server.js', 'src/serve.js', 'src/dev-lite.js', 'src/cli.js'] },
  },
});
