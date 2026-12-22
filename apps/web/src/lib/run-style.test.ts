import { describe, expect, it } from 'vitest';
import { BUILT_IN_EDITING_STYLES } from '@clip-network/shared';
import { DEFAULT_PILLS, RECIPES, creatorDefaultsFromPills, groupStyles, pillsFromRunStyle, recipeFor, runStyleFromPills } from './run-style';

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

  it('names the recipe the pills match, and none for a custom mix', () => {
    expect(recipeFor(DEFAULT_PILLS)).toBe('gaming');
    for (const recipe of RECIPES) expect(recipeFor(recipe.pills)).toBe(recipe.key);
    expect(recipeFor({ wordPop: false, facecamSplit: true, autoSfx: true })).toBeNull();
  });
});

describe('pillsFromRunStyle', () => {
  it('turns every recipe back into its own pills', () => {
    for (const recipe of RECIPES) expect(pillsFromRunStyle(runStyleFromPills(recipe.pills))).toEqual(recipe.pills);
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
  it('keeps a style nobody has grouped yet under More', () => {
    expect(groupStyles([{ id: 'builtin:new-one' }])).toEqual([{ label: 'More', styles: [{ id: 'builtin:new-one' }] }]);
  });
});
