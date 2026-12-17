/**
 * What Home puts first: the things only the person can do, most rewarding first. Pure, so the order is tested on its
 * own (home-turn.test.ts). The first row carries Home's one lime button; with no rows the paste box does.
 */
import { momentsLabel, recordingHref, type LinkedRecording } from './recording-link';

export type TurnRow = {
  key: 'review' | 'pick' | 'posts' | 'accounts' | 'channels';
  text: string;
  /** What it is about, under the text. */
  detail?: string;
  cta: string;
  href: string;
  problem?: boolean;
  thumbnailUrl?: string | null;
  /** A quieter way to the rest, when there is more than this row shows. */
  more?: { label: string; href: string };
};

export interface PickableRecording extends LinkedRecording {
  title: string;
  thumbnailUrl?: string | null;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Recordings nobody has picked anything from yet. One someone already picked from waits on Recordings, without nagging. */
export const untouched = <T extends LinkedRecording>(recordings: readonly T[]): T[] =>
  recordings.filter((recording) => (recording.momentsCount ?? 0) > 0 && !recording.clips?.length);

export function turnRows({ waiting, waitingTitle, waitingThumbnail, recordings, failedPosts, signedOut, failingChannels, canReview, canMake, canSchedule, canManage }: {
  /** Finished clips waiting for an OK. */
  waiting: number;
  waitingTitle?: string | null;
  waitingThumbnail?: string | null;
  /** Recordings with moments to pick, newest first. */
  recordings: readonly PickableRecording[];
  failedPosts: number;
  signedOut: number;
  failingChannels: readonly { id: string; displayName: string }[];
  canReview: boolean; canMake: boolean; canSchedule: boolean;
  /** Can add and fix channels and accounts. */
  canManage: boolean;
}): TurnRow[] {
  const fresh = canMake ? untouched(recordings) : [];
  const newest = fresh[0];
  return [
    ...(waiting && canReview ? [{
      key: 'review' as const, text: `${count(waiting, 'clip is', 'clips are')} ready for your OK`,
      detail: waiting === 1 ? waitingTitle ?? undefined : undefined, thumbnailUrl: waitingThumbnail,
      cta: `Review ${count(waiting, 'clip', 'clips')}`, href: '/approvals',
    }] : []),
    ...(newest ? [{
      key: 'pick' as const, text: momentsLabel(newest)!, detail: newest.title, thumbnailUrl: newest.thumbnailUrl,
      cta: 'Pick moments', href: recordingHref(newest),
      ...(fresh.length > 1 ? { more: { label: `${count(fresh.length - 1, 'more recording', 'more recordings')} to pick from`, href: '/sources?tab=pick' } } : {}),
    }] : []),
    ...(failedPosts && canSchedule ? [{
      key: 'posts' as const, problem: true, text: `${count(failedPosts, 'post', 'posts')} did not go out`, cta: failedPosts === 1 ? 'Fix post' : 'Fix posts', href: '/calendar?view=list',
    }] : []),
    ...(signedOut && canManage ? [{
      key: 'accounts' as const, problem: true, text: `${count(signedOut, 'account needs', 'accounts need')} a new sign-in`, cta: 'Sign in', href: '/social-accounts',
    }] : []),
    ...(failingChannels.length && canManage ? [{
      key: 'channels' as const, problem: true, text: `${count(failingChannels.length, 'channel', 'channels')} could not be checked`,
      detail: failingChannels.length === 1 ? failingChannels[0]!.displayName : undefined,
      cta: failingChannels.length === 1 ? 'Fix channel' : 'Fix channels', href: failingChannels.length === 1 ? `/creators/${failingChannels[0]!.id}` : '/creators',
    }] : []),
  ];
}

export type OpenPost = {
  id: string; platform: string; status: string; scheduledFor: string | null; errorMessage: string | null; accountHandle: string;
  clip: { id: string; title: string; durationSec: number; executionStatus: string; thumbnailUrl: string | null };
};
export type GoingOut = { clip: OpenPost['clip']; posts: OpenPost[] };

/** A clip in one of these states is not being made, so its posts wait for nothing that will come by itself. */
const ENDED = ['FAILED', 'CANCELLED', 'TIMED_OUT'];

/** Posts still on their way, one row per clip, the soonest first. */
export function goingOut(posts: readonly OpenPost[]): GoingOut[] {
  const byClip = new Map<string, GoingOut>();
  for (const post of posts) {
    if (!['SCHEDULED', 'PUBLISHING'].includes(post.status) || ENDED.includes(post.clip.executionStatus)) continue;
    const row = byClip.get(post.clip.id) ?? { clip: post.clip, posts: [] };
    row.posts.push(post);
    byClip.set(post.clip.id, row);
  }
  const at = (row: GoingOut) => Math.min(...row.posts.map((post) => (post.scheduledFor ? new Date(post.scheduledFor).getTime() : 0)));
  return [...byClip.values()].sort((a, b) => at(a) - at(b));
}
