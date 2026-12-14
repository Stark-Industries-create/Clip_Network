import { describe, expect, it } from 'vitest';
import { orderEditChecks, summarizeEditChecks, type EditCheck } from './edit-check';

describe('orderEditChecks', () => {
  it('puts things to look at first, then follows the order a viewer meets them', () => {
    const checks: EditCheck[] = [
      { id: 'ENDING', ok: false, detail: 'Runs 4.0 s past the last word.' },
      { id: 'HOOK', ok: true, detail: 'First word at 0.1 s.' },
      { id: 'FRAMING', ok: false, detail: 'The picture fills about a third of the frame.' },
      { id: 'CAPTION_PACE', ok: true, detail: 'Captions show up to 6 words at once.' },
    ];
    expect(orderEditChecks(checks).map((check) => [check.label, check.ok])).toEqual([
      ['Framing', false], ['Ending', false], ['Opening', true], ['Caption pace', true],
    ]);
  });

  it('leaves out kinds this page does not know', () => {
    const checks = [{ id: 'STORY', ok: false, detail: '?' }] as unknown as EditCheck[];
    expect(orderEditChecks(checks)).toEqual([]);
  });
});

describe('edit check coverage', () => {
  const checks: EditCheck[] = (['HOOK', 'FRAMING', 'VISUAL_CHANGE', 'ENDING', 'CAPTION_PACE'] as const)
    .map((id) => ({ id, ok: true, detail: 'OK' }));
  it('distinguishes missing checks from successful checks', () => {
    expect(summarizeEditChecks([]).summary).toBe('0/5 checked');
    expect(summarizeEditChecks(checks.slice(1, 3))).toMatchObject({
      summary: '2/5 checked', missing: ['Opening', 'Caption pace', 'Ending'],
    });
    expect(summarizeEditChecks(checks).summary).toBe('5/5 passed');
  });
  it('keeps a warning when duplicate results disagree', () => {
    expect(summarizeEditChecks([{ id: 'HOOK', ok: false, detail: 'Late' }, ...checks]))
      .toMatchObject({ open: 1, summary: '1 to review · 5/5 checked' });
  });
});
