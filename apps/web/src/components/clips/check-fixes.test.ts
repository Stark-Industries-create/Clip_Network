import { describe, expect, it } from 'vitest';
import { readCheckFixes } from './edit-check';

describe('readCheckFixes', () => {
  it('keeps fixes and skips for known checks only', () => {
    const fixes = readCheckFixes({
      fixes: [{ id: 'HOOK', change: 'Start 2.2 s later, on the first word.' }, { id: 'NEW_CHECK', change: 'x' }],
      skipped: [{ id: 'FRAMING', reason: 'Needs a crop or framing choice in the editor.' }],
    });
    expect(fixes?.fixes.map((fix) => fix.id)).toEqual(['HOOK']);
    expect(fixes?.skipped).toHaveLength(1);
  });

  it('shows nothing for a missing value', () => {
    expect(readCheckFixes(null)).toBeNull();
    expect(readCheckFixes({ fixes: 'no' })).toBeNull();
  });
});
