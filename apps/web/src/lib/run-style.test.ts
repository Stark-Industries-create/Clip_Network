import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILT_IN_EDITING_STYLES } from '@clip-network/shared';
import { DEFAULT_PILLS, creatorDefaultsFromPills, groupStyles, pillsForStyle, pillsFromRunStyle, runStyleFromPills, styleTabs } from './run-style';

describe('run style pills', () => {
  it('carries a full style only when selected', () => {
    expect(runStyleFromPills(DEFAULT_PILLS, 'builtin:studio-context').editingStyleId).toBe('builtin:studio-context');
    expect(runStyleFromPills(DEFAULT_PILLS)).not.toHaveProperty('editingStyleId');
  });
  it('turns every pill on into word-pop captions, facecam split and sound effects', () => {
    expect(runStyleFromPills(DEFAULT_PILLS)).toEqual({ captionStyle: 'HIGH_ENERGY', layout: 'SPLIT_FACECAM_BOTTOM', enableSfx: true });
  });

  it('falls back to clean captions, a centre crop and no sound effects when pills are off', () => {
    expect(runStyleFromPills({ wordPop: false, facecamSplit: false, autoSfx: false }))
      .toEqual({ captionStyle: 'CLEAN_MINIMAL', layout: 'CENTER_CROP_9_16', enableSfx: false });
  });

  it('gives a new channel the same style as its defaults', () => {
    expect(creatorDefaultsFromPills({ wordPop: true, facecamSplit: false, autoSfx: false }))
      .toEqual({ defaultCaptionStyle: 'HIGH_ENERGY', defaultLayout: 'CENTER_CROP_9_16', enableSfx: false });
  });

});

describe('pillsFromRunStyle', () => {
  it('turns every mix back into its own pills', () => {
    for (const wordPop of [true, false]) for (const facecamSplit of [true, false]) for (const autoSfx of [true, false]) {
      expect(pillsFromRunStyle(runStyleFromPills({ wordPop, facecamSplit, autoSfx }))).toEqual({ wordPop, facecamSplit, autoSfx });
    }
  });
  it('falls back to the default look', () => {
    expect(pillsFromRunStyle(null)).toEqual(DEFAULT_PILLS);
  });
});

describe('style groups', () => {
  it('shows every built-in style once, in groups of at most seven', () => {
    const groups = groupStyles(BUILT_IN_EDITING_STYLES);
    expect(groups.flatMap((g) => g.styles.map((s) => s.id)).sort()).toEqual(BUILT_IN_EDITING_STYLES.map((s) => s.id).sort());
    expect(groups.map((g) => g.label)).not.toContain('More');
    expect(Math.max(...groups.map((g) => g.styles.length))).toBeLessThanOrEqual(7);
  });
  it('has an example video and still for every built-in style', () => {
    const looks = join(__dirname, '../../public/media/looks');
    const missing = BUILT_IN_EDITING_STYLES.map((s) => s.id.replace('builtin:', ''))
      .filter((id) => !existsSync(join(looks, `${id}.mp4`)) || !existsSync(join(looks, `${id}.jpg`)));
    expect(missing).toEqual([]);
  });
  it('starts each style from its own sound and the framing of its kind of video', () => {
    const start = (id: string) => pillsForStyle(DEFAULT_PILLS, BUILT_IN_EDITING_STYLES.find((s) => s.id === `builtin:${id}`)!);
    expect(start('gaming').facecamSplit).toBe(true);
    expect(start('podcast-premium').facecamSplit).toBe(false);
    expect(start('studio-red').facecamSplit).toBe(false);
    expect(start('match').facecamSplit).toBe(true);
  });
  it('keeps a style nobody has grouped yet under More', () => {
    expect(groupStyles([{ id: 'builtin:new-one' }])).toEqual([{ label: 'More', styles: [{ id: 'builtin:new-one' }] }]);
  });
});

describe('styleTabs', () => {
  it('puts the styles on the plan first when some are locked, and adds no such tab when none are', () => {
    const builtIn = [{ id: 'builtin:gaming', locked: false }, { id: 'builtin:comedy', locked: true }];
    const tabs = styleTabs({ custom: [{ id: 'mine', locked: true }], builtIn });
    expect(tabs.map((tab) => tab.label)).toEqual(['On your plan', 'Your styles', 'Streams and gaming']);
    expect(tabs[0]!.styles.map((style) => style.id)).toEqual(['builtin:gaming']);
    expect(styleTabs({ custom: [], builtIn: builtIn.map((style) => ({ ...style, locked: false })) }).map((tab) => tab.label)).toEqual(['Streams and gaming']);
  });
});
