/** Approval states in which a clip still waits for someone to decide. */
export const AWAITING = ['AWAITING_APPROVAL', 'NEEDS_REVIEW'];

/** What the main button says, so it always names what will happen. */
export function postButtonLabel(clip: { approvalStatus: string }, scheduled: boolean, canReview: boolean) {
  if (clip.approvalStatus === 'APPROVED') return scheduled ? 'Schedule' : 'Post now';
  if (AWAITING.includes(clip.approvalStatus) && canReview) return scheduled ? 'Approve & schedule' : 'Approve & post';
  return 'Get posts ready';
}

