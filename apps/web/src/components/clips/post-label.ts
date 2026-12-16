/** Approval states in which a clip still waits for someone to decide. */
export const AWAITING = ['AWAITING_APPROVAL', 'NEEDS_REVIEW'];

/** A caption's title: its words without hashtags, spacing and letter case, for comparing two captions. */
export function captionTitle(caption: string) {
  return caption.replace(/#[\p{L}\p{N}_]+/gu, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** The accounts whose title another account uses too. */
export function repeatedTitles(captions: Readonly<Record<string, string>>): Set<string> {
  const byTitle = new Map<string, string[]>();
  for (const [id, caption] of Object.entries(captions)) {
    const title = captionTitle(caption);
    if (title) byTitle.set(title, [...(byTitle.get(title) ?? []), id]);
  }
  return new Set([...byTitle.values()].filter((ids) => ids.length > 1).flat());
}

/** What the main button says, so it always names what will happen. */
export function postButtonLabel(clip: { approvalStatus: string }, scheduled: boolean, canReview: boolean) {
  if (clip.approvalStatus === 'APPROVED') return scheduled ? 'Schedule' : 'Post now';
  if (AWAITING.includes(clip.approvalStatus) && canReview) return scheduled ? 'Approve & schedule' : 'Approve & post';
  return 'Get posts ready';
}

