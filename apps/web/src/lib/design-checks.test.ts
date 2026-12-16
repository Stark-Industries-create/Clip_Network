import { describe, expect, it } from 'vitest';
import { checkDesign, formatViolations, largestRadiusPx, normaliseColor, type DesignSample, type DesignSnapshot } from './design-checks';

const LIME = 'rgb(170, 250, 6)';

function sample(overrides: Partial<DesignSample> = {}): DesignSample {
  return {
    where: 'div',
    text: '',
    backgroundColor: 'rgba(0, 0, 0, 0)',
    backgroundImage: 'none',
    maskImage: 'none',
    radii: ['6px', '6px', '6px', '6px'],
    textTransform: 'none',
    fontSize: 14,
    hasVisibleText: false,
    ...overrides,
  };
}

/** A page that passes every rule: one lime New clip and nothing else of note. */
function cleanPage(extra: DesignSample[] = []): DesignSnapshot {
  return {
    limeColor: LIME,
    samples: [sample({ where: 'a "New clip"', text: 'New clip', backgroundColor: LIME, hasVisibleText: true }), ...extra],
  };
}

const rules = (snapshot: DesignSnapshot) => checkDesign(snapshot).map((v) => v.rule);

describe('design checks', () => {
  it('passes a page with exactly one lime fill and nothing else wrong', () => {
    expect(checkDesign(cleanPage([sample({ text: 'Clips', hasVisibleText: true })]))).toEqual([]);
  });

  it('flags a second lime fill, and no lime fill at all', () => {
    expect(rules(cleanPage([sample({ where: 'button "Approve"', backgroundColor: 'rgb(170,250,6)' })]))).toEqual(['lime']);
    expect(rules({ limeColor: LIME, samples: [sample()] })).toEqual(['lime']);
  });

  it('flags any radius above 6px, including pills and circles', () => {
    expect(rules(cleanPage([sample({ radii: ['12px', '12px', '12px', '12px'] })]))).toEqual(['radius']);
    expect(rules(cleanPage([sample({ radii: ['9999px', '0px', '0px', '0px'] })]))).toEqual(['radius']);
    expect(rules(cleanPage([sample({ radii: ['50%', '50%', '50%', '50%'] })]))).toEqual(['radius']);
    expect(rules(cleanPage([sample({ radii: ['0px', '0px', '0px', '0px'] })]))).toEqual([]);
  });

  it('flags gradients and masks', () => {
    expect(rules(cleanPage([sample({ backgroundImage: 'linear-gradient(rgb(0, 0, 0), rgba(0, 0, 0, 0))' })]))).toEqual(['gradient']);
    expect(rules(cleanPage([sample({ backgroundImage: 'radial-gradient(circle, red, blue)' })]))).toEqual(['gradient']);
    expect(rules(cleanPage([sample({ backgroundImage: 'url("thumb.jpg")' })]))).toEqual([]);
    expect(rules(cleanPage([sample({ maskImage: 'linear-gradient(black, transparent)' })]))).toEqual(['mask']);
  });

  it('flags em and en dashes in text, titles and labels, but not hyphens', () => {
    expect(rules(cleanPage([sample({ text: '12:04 – 12:46', hasVisibleText: true })]))).toEqual(['dash']);
    expect(rules(cleanPage([sample({ text: 'Score — none' })]))).toEqual(['dash']);
    expect(rules(cleanPage([sample({ text: 'Re-run the clip', hasVisibleText: true })]))).toEqual([]);
  });

  it('flags uppercase and small text only where text is visible', () => {
    expect(rules(cleanPage([sample({ text: 'Status', hasVisibleText: true, textTransform: 'uppercase' })]))).toEqual(['uppercase']);
    expect(rules(cleanPage([sample({ textTransform: 'uppercase' })]))).toEqual([]);
    expect(rules(cleanPage([sample({ text: '0:42', hasVisibleText: true, fontSize: 11 })]))).toEqual(['small-text']);
    expect(rules(cleanPage([sample({ text: '0:42', hasVisibleText: true, fontSize: 12 })]))).toEqual([]);
  });

  it('honours custom limits', () => {
    const page = cleanPage([sample({ radii: ['8px', '8px', '8px', '8px'] })]);
    expect(checkDesign(page, { maxRadiusPx: 8 })).toEqual([]);
    expect(checkDesign({ limeColor: LIME, samples: [] }, { expectedLimeFills: 0 })).toEqual([]);
  });

  it('reads radii and colours the way browsers report them', () => {
    expect(largestRadiusPx(['6px 4px', '0px', '0px', '0px'])).toBe(6);
    expect(largestRadiusPx(['0px', '0%', '0px', '0px'])).toBe(0);
    expect(normaliseColor('RGB(1, 2, 3)')).toBe('rgb(1,2,3)');
  });

  it('formats one line per violation', () => {
    const text = formatViolations(checkDesign({ limeColor: LIME, samples: [sample({ where: 'span "x"', text: 'a — b' })] }));
    expect(text.split('\n')).toEqual(['lime: page: 0 lime fills, expected 1', 'dash: span "x": a — b']);
  });
});
