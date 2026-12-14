import { describe, expect, it } from 'vitest';
import { orderEditChecks, type EditCheck } from './edit-check';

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
