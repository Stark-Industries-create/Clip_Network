import { describe, expect, it } from 'vitest';
import { approvalToast } from './approval-toast';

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
