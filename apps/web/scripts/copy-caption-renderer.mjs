// Copies the libass WebAssembly build (JASSUB) into public/caption-renderer, so the editor loads it from
// the site's own origin. Runs before `next dev` and `next build`; the folder is not committed.
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const wasmDir = join(dirname(createRequire(import.meta.url).resolve('jassub/package.json')), 'dist', 'wasm');
const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'caption-renderer');
mkdirSync(target, { recursive: true });
for (const file of readdirSync(wasmDir).filter((name) => /\.(js|wasm)$/.test(name))) {
  copyFileSync(join(wasmDir, file), join(target, file));
}
console.log(`Caption renderer copied to ${target}`);
