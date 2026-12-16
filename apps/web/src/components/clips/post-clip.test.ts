import { describe, expect, it } from 'vitest';
import { captionTitle, postButtonLabel, repeatedTitles } from './post-label';

describe('repeatedTitles', () => {
  it('finds accounts with the same title, whatever their hashtags, spacing or case', () => {
    expect(captionTitle('  Ni hao  Chat #speed #a_b')).toBe('ni hao chat');
    expect(repeatedTitles({ a: 'Ni hao chat #x', b: 'ni hao  chat #y', c: 'Other #x' })).toEqual(new Set(['a', 'b']));
    expect(repeatedTitles({ a: '#x', b: '#x', c: '' })).toEqual(new Set());
  });
});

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
