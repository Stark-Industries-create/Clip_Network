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
