/**
 * The sum behind the clipping pay calculator (/clipping-pay-calculator). Kept apart from the page so the order of
 * the steps is tested and the page can describe it exactly:
 *
 *   1. earned   = counted views / 1,000 x rate
 *   2. capped   = earned, limited to the campaign's maximum payout per clip (0 means no maximum)
 *   3. fee      = capped x the marketplace fee
 *   4. paid     = capped - fee, or 0 when that is below the campaign's minimum payout per clip
 */

export type PayInput = {
  /** Counted (verified) views on one clip. */
  views: number;
  /** Pay per 1,000 counted views, in dollars. */
  ratePer1000: number;
  /** Marketplace fee on per-view pay, as a percentage (10 means 10%). */
  feePercent: number;
  /** Smallest payout the campaign makes for one clip, in dollars (0 for none). */
  minPayout: number;
  /** Largest payout the campaign makes for one clip, in dollars (0 for none). */
  maxPayout: number;
  /** Clips like this one in a month, for the monthly total. */
  clipsPerMonth: number;
};

export type PayResult = {
  earned: number;
  capped: number;
  fee: number;
  paid: number;
  monthly: number;
  /** True when the per-clip maximum cut the payout. */
  hitCap: boolean;
  /** True when the payout fell below the per-clip minimum and so is 0. */
  belowMin: boolean;
  /** Counted views at which one clip reaches the maximum payout, or null with no maximum or no rate. */
  viewsToCap: number | null;
};

/** A non-negative finite number, or 0. */
function clean(n: number): number {
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function clippingPay(input: PayInput): PayResult {
  const views = clean(input.views);
  const rate = clean(input.ratePer1000);
  const feeShare = Math.min(clean(input.feePercent), 100) / 100;
  const min = clean(input.minPayout);
  const max = clean(input.maxPayout);
  const clips = Math.floor(clean(input.clipsPerMonth));

  const earned = (views / 1000) * rate;
  const hitCap = max > 0 && earned > max;
  const capped = hitCap ? max : earned;
  const fee = capped * feeShare;
  const afterFee = capped - fee;
  const belowMin = min > 0 && afterFee > 0 && afterFee < min;
  const paid = belowMin ? 0 : afterFee;
  return {
    earned,
    capped,
    fee,
    paid,
    monthly: paid * clips,
    hitCap,
    belowMin,
    viewsToCap: max > 0 && rate > 0 ? Math.ceil((max / rate) * 1000) : null,
  };
}
