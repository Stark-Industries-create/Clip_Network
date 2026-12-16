/**
 * The post counts a group approval returns as `totals` on POST /api/v1/clips/bulk, so the review queue can say
 * "Posting to N accounts" (or that posting is paused) the same way it does for one clip. Each ok result carries
 * the same arrays the single decision route returns; a refused clip made no posts and adds nothing.
 */
export interface BulkDecisionOutcome {
  ok: boolean;
  publishedPosts?: unknown[];
  tiktokInboxPosts?: unknown[];
  heldPosts?: unknown[];
}

export interface BulkTotals {
  published: number;
  tiktokInbox: number;
  held: number;
}

export function bulkTotals(results: BulkDecisionOutcome[]): BulkTotals {
  const totals: BulkTotals = { published: 0, tiktokInbox: 0, held: 0 };
  for (const result of results) {
    if (!result.ok) continue;
    totals.published += result.publishedPosts?.length ?? 0;
    totals.tiktokInbox += result.tiktokInboxPosts?.length ?? 0;
    // A clip approved while posting was not paused has no heldPosts array at all.
    totals.held += result.heldPosts?.length ?? 0;
  }
  return totals;
}
