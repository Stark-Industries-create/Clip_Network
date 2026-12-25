import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RunCost } from './RunCost';
import type { RunPlan } from '@/lib/replay-preview';

const plan: RunPlan = { maxSegmentSec: 7200, suggestedSegment: null, verdict: 'OK', message: 'm', clipsLeft: 5, secondsLeft: 3 * 3600, alreadyCharged: false, clipsPerRun: null };
const text = (over: Partial<RunPlan>, lengthSec: number, blocked = false) =>
  renderToStaticMarkup(<RunCost plan={{ ...plan, ...over }} lengthSec={lengthSec} blocked={blocked} upgradeTo="/up" />).replace(/<[^>]+>/g, '');

describe('What a run costs', () => {
  it('follows the length of the chosen part', () => {
    expect(text({}, 3600)).toContain('Uses 1 h');
    expect(text({}, 3600)).toContain('2 h left this month after it.');
    expect(text({}, 900)).toContain('Uses 15 min');
    expect(text({}, 900)).toContain('2 h 45 min left this month after it.');
  });
  it('says when nothing would be left', () => {
    expect(text({}, 3 * 3600)).toContain('Nothing left this month after it.');
  });
  it('does not claim time is used for a video this month already counted', () => {
    const out = text({ alreadyCharged: true }, 3600);
    expect(out).toContain('Uses no more time');
    expect(out).not.toContain('after it');
  });
  it('offers the way out when the plan has no room', () => {
    expect(text({ message: 'No room.' }, 3600, true)).toBe('No room. Upgrade');
  });
});
