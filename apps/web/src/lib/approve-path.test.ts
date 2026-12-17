import { describe, expect, it } from 'vitest';
import { needsAccountPick } from './approve-path';

describe('needsAccountPick', () => {
  it('asks for accounts when no rule and no post would send the clip anywhere', () => {
    expect(needsAccountPick([], 0)).toBe(true);
    expect(needsAccountPick(undefined, 0)).toBe(true);
    expect(needsAccountPick([{ status: 'CANCELLED' }], 0)).toBe(true);
  });
  it('approves straight away when a rule or a post that is ready covers it', () => {
    expect(needsAccountPick([], 2)).toBe(false);
    expect(needsAccountPick([{ status: 'AWAITING_APPROVAL' }], 0)).toBe(false);
    expect(needsAccountPick([{ status: 'SCHEDULED' }], 0)).toBe(false);
  });
  it('does not open a picker that could offer nothing: an account with a failed post is already set', () => {
    expect(needsAccountPick([{ status: 'FAILED' }], 0)).toBe(false);
    expect(needsAccountPick([{ status: 'BLOCKED' }, { status: 'CANCELLED' }], 0)).toBe(false);
  });
  it('assumes nothing while the answer is not in yet', () => {
    expect(needsAccountPick([], undefined)).toBe(false);
    expect(needsAccountPick([], null)).toBe(false);
  });
});
