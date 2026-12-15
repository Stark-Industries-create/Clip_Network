import { describe, expect, it } from 'vitest';
import { captionPages } from '../index.js';

const w = (text: string, startSec: number, endSec = startSec + 0.3) => ({ text, startSec, endSec });

describe('caption pages', () => {
  it('ends a page at a sentence or clause end, so one page never shows two thoughts', () => {
    const words = [w('It', 0), w('exploded.', 0.3), w('Nobody', 0.7), w('was', 1), w('hurt,', 1.3), w('honestly.', 1.6)];
    expect(captionPages(words, 8).map((page) => page.map((x) => x.text).join(' '))).toEqual(['It exploded.', 'Nobody was hurt,', 'honestly.']);
  });

  it('ends a page before a pause and at the word limit', () => {
    const words = [w('one', 0), w('two', 0.3), w('three', 2), w('four', 2.3), w('five', 2.6), w('six', 2.9), w('seven', 3.2)];
    expect(captionPages(words, 3).map((page) => page.length)).toEqual([2, 3, 2]);
  });

  it('never leaves a single word alone because of a comma', () => {
    expect(captionPages([w('Well,', 0), w('I', 0.3), w('think', 0.6)], 8).map((page) => page.length)).toEqual([3]);
  });
});
