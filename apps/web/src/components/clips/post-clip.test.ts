import { describe, expect, it } from 'vitest';
import { postButtonLabel } from './post-label';

describe('postButtonLabel', () => {
  it('names what the main button will do', () => {
    expect(postButtonLabel({ approvalStatus: 'APPROVED' }, false, true)).toBe('Post now');
    expect(postButtonLabel({ approvalStatus: 'APPROVED' }, true, false)).toBe('Schedule');
    expect(postButtonLabel({ approvalStatus: 'AWAITING_APPROVAL' }, false, true)).toBe('Approve & post');
    expect(postButtonLabel({ approvalStatus: 'NEEDS_REVIEW' }, true, true)).toBe('Approve & schedule');
    // Someone who cannot approve only gets the posts ready.
    expect(postButtonLabel({ approvalStatus: 'AWAITING_APPROVAL' }, false, false)).toBe('Get posts ready');
  });
});
