import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILT_IN_EDITING_STYLES } from '@clip-network/shared';
import { HERO_LOOKS, LOOK_COUNT, LOOK_KINDS } from './looks';

const media = (path: string) => existsSync(join(process.cwd(), 'public/media', path));

describe('home page looks', () => {
  it('shows only looks the product has, under their own names, with a video and a still', () => {
    const names = new Map(BUILT_IN_EDITING_STYLES.map((style) => [style.id.replace('builtin:', ''), style.name]));
    for (const look of [...HERO_LOOKS, ...LOOK_KINDS.flatMap((kind) => kind.looks)]) {
      expect(names.get(look.id), look.id).toBe(look.name);
      expect(media(`looks/${look.id}.mp4`) && media(`looks/${look.id}.jpg`), look.id).toBe(true);
    }
  });
  it('has the unedited still of every clip in the strip', () => {
    for (const look of HERO_LOOKS) expect(media(`raw/${look.id}.jpg`), look.id).toBe(true);
  });
  it('uses each stock video once across the style examples, product page and emails', () => {
    const script = readFileSync(join(process.cwd(), '../../scripts/style-previews.mjs'), 'utf8');
    const footage = [...script.matchAll(/: \[(?:'[a-z-]+', )?(\d{6,}), '/g)].map((match) => match[1]);
    expect(footage.length).toBeGreaterThan(LOOK_COUNT);
    expect(footage.filter((id, at) => footage.indexOf(id) !== at)).toEqual([]);
  });
  it('counts every built-in look except the automatic one', () => {
    expect(LOOK_COUNT).toBe(BUILT_IN_EDITING_STYLES.length - 1);
  });
});
