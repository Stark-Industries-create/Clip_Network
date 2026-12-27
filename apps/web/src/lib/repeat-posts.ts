import { humanize } from './humanize';

/**
 * The same clip on several accounts of one platform (the API's repeat-posts.ts): what the posting windows say about it.
 * They only warn; posting anyway is a person's choice.
 */

/** An account that already has the clip or will get it (`GET /api/v1/clips/repeats`). */
export interface RepeatPost { socialAccountId: string; platform: string; handle: string; live: boolean }

type Account = { id: string; platform: string };

/** Accounts of the same platform, other than this one, that have or will get the clip. */
export function repeatsOn(account: Account, repeats: readonly RepeatPost[]) {
  return repeats.filter((repeat) => repeat.platform === account.platform && repeat.socialAccountId !== account.id);
}

/** Platforms on which more than one of these accounts is picked, with how many. */
export function crowdedPlatforms(picked: readonly Account[]) {
  const counts = new Map<string, number>();
  for (const account of picked) counts.set(account.platform, (counts.get(account.platform) ?? 0) + 1);
  return [...counts].filter(([, count]) => count > 1).map(([platform, count]) => ({ platform, count }));
}

/** The first account of each platform, without platforms where the clip is out or planned on another account. */
export function onePerPlatform<T extends Account>(accounts: readonly T[], repeats: readonly RepeatPost[] = []): T[] {
  const seen = new Set<string>();
  return accounts.filter((account) => {
    if (seen.has(account.platform) || repeatsOn(account, repeats).length) return false;
    seen.add(account.platform);
    return true;
  });
}

const NAMES: Record<string, string> = {
  YOUTUBE_SHORTS: 'YouTube', YOUTUBE: 'YouTube', TIKTOK: 'TikTok', INSTAGRAM_REELS: 'Instagram', FACEBOOK_REELS: 'Facebook', X: 'X', LINKEDIN: 'LinkedIn',
};
const nameOf = (platform: string) => NAMES[platform] ?? humanize(platform);

/**
 * The warning for these picked accounts, or null. One reason is enough: for one clip where it already is, for many
 * clips that every one of them would go to several accounts of a platform. `canKeepOne` is false when dropping accounts would leave nothing to post to.
 */
export function repeatMessage(picked: readonly Account[], repeatsByClip: readonly (readonly RepeatPost[])[]) {
  const crowded = crowdedPlatforms(picked);
  const out = repeatsByClip.map((repeats) => picked.flatMap((account) => repeatsOn(account, repeats)))
    .filter((found) => found.length > 0);
  if (!crowded.length && !out.length) return null;
  const single = repeatsByClip.length === 1;
  const lines: string[] = [];
  const platforms = new Set(crowded.map(({ platform }) => platform));
  const sayWhere = out.length > 0 && (single || !crowded.length);
  if (sayWhere) {
    const first = out[0]!.find((repeat) => repeat.live) ?? out[0]![0]!;
    for (const found of out) for (const repeat of found) platforms.add(repeat.platform);
    lines.push(single
      ? `This clip ${first.live ? 'is already on' : 'is already set for'} ${first.handle}.`
      : `${out.length} of these ${repeatsByClip.length} clips already ${out.length === 1 ? 'goes' : 'go'} to another account.`);
  }
  if (!sayWhere) {
    const where = crowded.map(({ platform, count }) => `${count} ${nameOf(platform)} accounts`).join(' and ');
    lines.push(`${single ? 'The same clip' : 'Every clip'} would go to ${where}.`);
  }
  if ([...platforms].some((platform) => platform.startsWith('YOUTUBE'))) lines.push('YouTube can count repeats across channels as spam.');
  const kept = onePerPlatform(picked, single ? repeatsByClip[0] : []);
  return { text: lines.join(' '), canKeepOne: kept.length > 0 && kept.length < picked.length };
}
