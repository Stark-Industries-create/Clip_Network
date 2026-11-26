import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Each API test file builds its own SQLite database in beforeAll. With every file starting at once
    // (and FFmpeg render tests running beside them) that setup can take longer than the 10 s default.
    hookTimeout: 60_000,
    testTimeout: 30_000,
  },
});
