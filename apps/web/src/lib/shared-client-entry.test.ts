import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Browser pages import `@clip-network/shared/client` so zod (about 27 kB gzipped) stays out of their bundles. That
 * only holds while every file the entry reaches imports nothing but its own siblings, and never zod.
 */
const SHARED_SRC = path.resolve(__dirname, '../../../../packages/shared/src');

function importsOf(file: string) {
  const source = readFileSync(path.join(SHARED_SRC, file), 'utf8');
  return [...source.matchAll(/^\s*(?:import|export)\b[^'"]*from\s+['"]([^'"]+)['"]/gm)].map((match) => match[1]!);
}

describe('the shared package client entry', () => {
  it('reaches only zod-free files', () => {
    const seen = new Set<string>();
    const queue = ['client.ts'];
    while (queue.length) {
      const file = queue.shift()!;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const spec of importsOf(file)) {
        expect(spec.startsWith('./'), `${file} imports ${spec}`).toBe(true);
        queue.push(spec.slice(2).replace(/\.js$/, '.ts'));
      }
    }
    expect([...seen].sort()).toEqual(['client.ts', 'frames.ts', 'plans.ts']);
  });
});
