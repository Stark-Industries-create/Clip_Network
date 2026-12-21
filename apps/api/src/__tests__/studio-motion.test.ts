import { describe, expect, it } from 'vitest';
import { quotePlan } from '../engines/editing/motion.js';
import { studioSample } from '../engines/editing/studio-audio.js';

describe('Studio motion and sound', () => {
  it('uses complete lines and skips incomplete thoughts and the intro', () => {
    expect(quotePlan([{startSec:1,endSec:3,text:'The opening question?'}],20)).toBeUndefined();
    expect(quotePlan([{startSec:6,endSec:8,text:'the sentence stops'}],20)).toBeUndefined();
    const line = 'Solar panels generate electricity.';
    const plan = quotePlan([{startSec:6,endSec:8,text:line}],20)!;
    expect(plan.props.words.map(w=>w.text).join(' ')).toBe(line);
    expect(plan.atSec).toBeCloseTo(5.8);
    expect(plan.props.words[0]?.at).toBe(6);
  });
  for (const kind of ['BOOM','WHOOSH','SWIPE'] as const) {
    it('renders a clean stereo ' + kind, () => {
      const pcm = studioSample(kind);
      expect(pcm.readUInt32LE(24)).toBe(48000);
      expect(pcm.readUInt16LE(22)).toBe(2);
      expect(pcm.readUInt32LE(40)).toBe(pcm.length-44);
      let peak = 0;
      for (let i=44;i<pcm.length;i+=2) peak=Math.max(peak,Math.abs(pcm.readInt16LE(i)));
      expect(peak).toBeGreaterThan(10000);
      expect(peak).toBeLessThan(32000);
      expect(Math.abs(pcm.readInt16LE(pcm.length-2))).toBeLessThan(50);
    });
  }
});
