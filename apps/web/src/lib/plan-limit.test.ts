import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from './saas-types';
import { onPlanLimit, reportPlanLimit, saidByUpgradePrompt } from './plan-limit';

const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));

describe('plan limits', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('opens the upgrade question for any action the plan refuses, and for nothing else', async () => {
    const shown: string[] = [];
    const stop = onPlanLimit((message) => shown.push(message));
    answer(402, { success: false, errorCode: 'PLAN_LIMIT_REACHED', error: 'Autopilot is part of Starter.' });
    await apiRequest('/api/v1/workspace/automation', { method: 'PATCH', body: {} });
    // Reading a page never interrupts anyone.
    await apiRequest('/api/v1/workspace/automation');
    answer(403, { success: false, error: 'Ask an admin.' });
    await apiRequest('/api/v1/creators', { method: 'POST', body: {} });
    expect(shown).toEqual(['Autopilot is part of Starter.']);
    stop();
  });

  it('says it once: the same words are not repeated as a toast', () => {
    const stop = onPlanLimit(() => undefined);
    reportPlanLimit('No clips left.', 1000);
    expect(saidByUpgradePrompt('No clips left.', 2000)).toBe(true);
    expect(saidByUpgradePrompt('Something else.', 2000)).toBe(false);
    expect(saidByUpgradePrompt('No clips left.', 9000)).toBe(false);
    stop();
  });
});
