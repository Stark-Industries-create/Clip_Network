import { describe, expect, it } from 'vitest';
import { approvalToast, bulkApprovalToast, isPlainApproval } from './approval-toast';

describe('Approval toast', () => {
  it('never counts a TikTok inbox handoff as posting', () => {
    expect(approvalToast(2, 0)).toBe('Approved. Posting to 2 accounts.');
    expect(approvalToast(1, 1)).toBe('Approved. Posting to 1 account. TikTok is not posted yet: send it to your TikTok inbox from Calendar, then finish it in the TikTok app.');
    expect(approvalToast(0, 1)).toBe('Approved. TikTok is not posted yet: send it to your TikTok inbox from Calendar, then finish it in the TikTok app.');
    expect(approvalToast(0, 0)).toBe('Approved. Use Post or schedule to pick the accounts it goes to.');
  });

  it('says a held post waits for posting to resume', () => {
    expect(approvalToast(0, 0, 2)).toBe('Approved. Posting is paused for a moment, so it goes out to 2 accounts as soon as it resumes.');
    expect(approvalToast(0, 0, 0)).toBe('Approved. Use Post or schedule to pick the accounts it goes to.');
  });
});

const INBOX = ' TikTok is not posted yet: send it to your TikTok inbox from Calendar, then finish it in the TikTok app.';

describe('Group approval toast', () => {
  it('says only how many clips were approved when the server sent no totals', () => {
    expect(bulkApprovalToast(4)).toBe('Approved 4 clips.');
    expect(bulkApprovalToast(1)).toBe('Approved 1 clip.');
  });

  it('says held posts go out when posting resumes', () => {
    expect(bulkApprovalToast(3, { published: 0, tiktokInbox: 0, held: 5 }))
      .toBe('Approved 3 clips. Posting is paused for a moment, so they go out as soon as it resumes.');
  });

  it('counts the accounts posted to', () => {
    expect(bulkApprovalToast(3, { published: 6, tiktokInbox: 0, held: 0 })).toBe('Approved 3 clips. Posting to 6 accounts.');
    expect(bulkApprovalToast(1, { published: 1, tiktokInbox: 0, held: 0 })).toBe('Approved 1 clip. Posting to 1 account.');
    // Some posts held and some sent: the sent ones are what the person can see happen now.
    expect(bulkApprovalToast(2, { published: 2, tiktokInbox: 0, held: 1 })).toBe('Approved 2 clips. Posting to 2 accounts.');
  });

  it('adds the TikTok inbox step whenever one is waiting', () => {
    expect(bulkApprovalToast(2, { published: 2, tiktokInbox: 1, held: 0 })).toBe(`Approved 2 clips. Posting to 2 accounts.${INBOX}`);
    expect(bulkApprovalToast(2, { published: 0, tiktokInbox: 2, held: 0 })).toBe(`Approved 2 clips.${INBOX}`);
    expect(bulkApprovalToast(2, { published: 0, tiktokInbox: 1, held: 1 }))
      .toBe(`Approved 2 clips. Posting is paused for a moment, so they go out as soon as it resumes.${INBOX}`);
  });

  it('says just the count when nothing posted and nothing waits', () => {
    expect(bulkApprovalToast(2, { published: 0, tiktokInbox: 0, held: 0 })).toBe('Approved 2 clips.');
  });
});

describe('Plain approval', () => {
  it('is plain only when it posted and nothing was held or left for the TikTok inbox', () => {
    expect(isPlainApproval(2, 0, 0)).toBe(true);
    expect(isPlainApproval(0, 0, 0)).toBe(false);
    expect(isPlainApproval(2, 1, 0)).toBe(false);
    expect(isPlainApproval(2, 0, 1)).toBe(false);
    expect(isPlainApproval(0, 0, 2)).toBe(false);
  });
});
