import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BrandLoader, BrandMark } from './BrandMark';

describe('BrandMark', () => {
  it('stays still unless asked to move', () => {
    const out = renderToStaticMarkup(<BrandMark />);
    expect(out).toContain('aria-hidden="true"');
    expect(out.match(/<path/g)).toHaveLength(4);
    expect(out).not.toContain('cn-mark');
    expect(out).not.toContain('--cut-x');
  });

  it('gives every piece its own place in the row when it moves', () => {
    const out = renderToStaticMarkup(<BrandMark motion="hover" />);
    expect(out).toContain('cn-mark cn-mark-hover');
    expect(new Set(out.match(/--cut-x:-?\d+px/g)).size).toBe(4);
  });
});

describe('BrandLoader', () => {
  it('says what is loading', () => {
    const out = renderToStaticMarkup(<BrandLoader label="Opening the editor…" />);
    expect(out).toContain('role="status"');
    expect(out).toContain('Opening the editor…');
  });
});
