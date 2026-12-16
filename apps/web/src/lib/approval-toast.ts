/**
 * What "Approve and post" did, in one toast. An approved TikTok post from an app TikTok has not audited
 * is not live: it waits for a person to send it to the TikTok inbox (Calendar) and finish it in TikTok.
 */
export function approvalToast(posted: number, tiktokInbox: number, held = 0) {
  const accounts = (n: number) => `${n} ${n === 1 ? 'account' : 'accounts'}`;
  const inbox = tiktokInbox
    ? `TikTok is not posted yet: send it to your TikTok inbox from Calendar, then finish it in the TikTok app.`
    : '';
  // Clip Network paused all posting for a moment: the approval stands and the posts go out on resume.
  if (held && !posted) return `Approved. Posting is paused for a moment, so it goes out to ${accounts(held)} as soon as it resumes.${inbox ? ` ${inbox}` : ''}`;
  if (posted) return `Approved. Posting to ${accounts(posted)}.${inbox ? ` ${inbox}` : ''}`;
  if (tiktokInbox) return `Approved. ${inbox}`;
  return 'Approved. Use Post or schedule to pick the accounts it goes to.';
}

/**
 * True when a single approval's outcome is plain enough to say in the review queue's own status line instead of
 * a toast: it went out to at least one account, nothing was held by a posting pause, and nothing waits in the
 * TikTok inbox. Anything else needs the fuller toast text from approvalToast.
 */
export function isPlainApproval(published: number, tiktokInbox: number, held: number): boolean {
  return published > 0 && tiktokInbox === 0 && held === 0;
}

/**
 * What a group approval did, in one toast. `totals` comes from newer servers only (the bulk route counts the
 * posts each approval made); without it the toast says just how many clips were approved.
 */
export function bulkApprovalToast(succeeded: number, totals?: { published: number; tiktokInbox: number; held: number }): string {
  const clips = `${succeeded} ${succeeded === 1 ? 'clip' : 'clips'}`;
  if (!totals) return `Approved ${clips}.`;
  const inbox = totals.tiktokInbox
    ? ' TikTok is not posted yet: send it to your TikTok inbox from Calendar, then finish it in the TikTok app.'
    : '';
  if (totals.held > 0 && totals.published === 0) {
    return `Approved ${clips}. Posting is paused for a moment, so they go out as soon as it resumes.${inbox}`;
  }
  if (totals.published > 0) {
    return `Approved ${clips}. Posting to ${totals.published} ${totals.published === 1 ? 'account' : 'accounts'}.${inbox}`;
  }
  return `Approved ${clips}.${inbox}`;
}
