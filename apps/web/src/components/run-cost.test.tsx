import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RunCost } from './RunCost';
import type { RunPlan } from '@/lib/replay-preview';

const plan: RunPlan = { maxSegmentSec: 7200, suggestedSegment: null, verdict: 'OK', message: 'm', clipsLeft: 5, secondsLeft: 3 * 3600, monthlyHours: 5, alreadyCharged: false, clipsPerRun: null };
const text = (over: Partial<RunPlan>, lengthSec: number) =>
  renderToStaticMarkup(<RunCost plan={{ ...plan, ...over }} lengthSec={lengthSec} />).replace(/<[^>]+>/g, '');

describe('What a run costs', () => {
  it('follows the length of the chosen part', () => {
    expect(text({}, 3600)).toContain('Uses 1 h');
    expect(text({}, 3600)).toContain('2 h of 5 h left after it. Resets 1 ');
    expect(text({}, 900)).toContain('Uses 15 min');
    expect(text({}, 900)).toContain('2 h 45 min of 5 h left after it.');
  });
  it('says when nothing would be left', () => {
    expect(text({}, 3 * 3600)).toContain('Nothing of 5 h left after it.');
  });
  it('does not claim time is used for a video this month already counted', () => {
    const out = text({ alreadyCharged: true }, 3600);
    expect(out).toContain('Uses no more time');
    expect(out).not.toContain('after it');
  });
});
