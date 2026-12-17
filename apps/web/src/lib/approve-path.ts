/**
 * What "Approve & post" has to do for one clip. Approving sends the posts a clip already has plus one for every
 * posting rule of its creator; with neither, it would approve the clip and post nothing, so the account picker comes
 * first. Pure (no React), so the rule is tested on its own (approve-path.test.ts) and every page shares it.
 */

/**
 * True when a person has to pick accounts before approving. An account with any post that was not cancelled is already
 * set, also when that post failed: the picker could not offer it again. `ruleAccounts` is how many accounts the creator's posting
 * rules reach (`total` from GET /clips/destinations); while that is not known yet nothing is assumed, and approving
 * goes ahead as it always did.
 */
export function needsAccountPick(posts: readonly { status: string }[] | null | undefined, ruleAccounts: number | null | undefined): boolean {
  if (ruleAccounts !== 0) return false;
  return (posts ?? []).every((post) => post.status === 'CANCELLED');
}
