import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The same `@/` alias as tsconfig.json, and JSX compiled for React, so kit components can be rendered in tests
// (react-dom/server, no browser needed). Test discovery is vitest's default, as before.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  esbuild: { jsx: 'automatic' },
});
