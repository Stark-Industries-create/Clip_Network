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

describe('music level in the summary', () => {
  it('counts the music check only on clips that have it', async () => {
    const { summarizeEditChecks } = await import('./edit-check');
    const base = ['HOOK', 'FRAMING', 'VISUAL_CHANGE', 'CAPTION_PACE', 'ENDING', 'DEAD_PICTURE', 'SAFE_ZONE', 'LOUDNESS']
      .map((id) => ({ id, ok: true, detail: '' })) as Parameters<typeof summarizeEditChecks>[0];
    expect(summarizeEditChecks(base).summary).toBe('8/8 passed');
    expect(summarizeEditChecks([...base, { id: 'MUSIC_LEVEL', ok: false, detail: 'Loud' }]).summary).toBe('1 to review · 9/9 checked');
  });
});
