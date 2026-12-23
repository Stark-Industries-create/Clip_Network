import type { ClipJob, Prisma } from '@prisma/client';
import { validatePostForPlatform } from '../../integrations/publishing.js';
import { isFillerLine, isSloppyTitle } from './clip-context.js';

/** Hesitations inside a line ("divided um about that"): spoken, but never written in a title. */
const INLINE_HESITATION = /,?\s+\b(?:um+|uh+|uhm+|erm+)\b,?(?=\s)/gi;
const LEADING_FILLER = /^(?:(?:so|and|but|um+|uh+|like|okay|ok|well|yeah|you know|i mean|right|anyway)[,.!]?\s+)+/i;
const MAX_TITLE = 100;

/**
 * A title from what is said in a clip: the punchiest complete sentence (questions and exclamations
 * first, then sentences of a readable length), without leading filler, capped at 70 characters on a
 * word boundary. Null when the clip has no usable speech (gameplay, music, a few words).
 */
/** One to three words said again right after themselves, any number of times. */
const STUTTER = /(?<![\p{L}\p{N}'])((?:[\p{L}\p{N}']+ ){0,2}[\p{L}\p{N}']+)(?:,? \1)+(?![\p{L}\p{N}'])/giu;

/** "Like" said as a pause: between commas, before a number, or between the same word twice ("what like what"). */
const withoutLike = (sentence: string) => sentence
  .replace(/,\s*like,\s*/gi, ' ').replace(/\b([\p{L}']+) like \1\b/giu, '$1').replace(/\b(last|next|about|over|for|in) like (?=\d)/gi, '$1 ');

export function speechTitle(transcript: string): string | null {
  const sentences = transcript
    // Caption tracks mark speaker changes with ">>" and sounds with [brackets]; neither belongs in a title.
    .replace(/>>+/g, ' ').replace(/\[[^\]]*\]/g, ' ').replace(INLINE_HESITATION, ' ').replace(/\s+/g, ' ').trim()
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.replace(/^[^\p{L}\p{N}]+/u, '').replace(LEADING_FILLER, '').replace(/^[^\p{L}\p{N}]+/u, '').trim())
    // Emoji never belong in a title, and a line of filler or one with generated-title vocabulary is not the clip's line.
    .map((sentence) => sentence.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').replace(/\s+/g, ' ').replace(/\s+([.,!?;:])/g, '$1').trim())
    // A stutter ("that was that was that was", "is is") is said once in a title; the clip's captions keep every word.
    .map((sentence) => withoutLike(sentence).replace(STUTTER, '$1'))
    .filter((sentence) => sentence.replace(/[^\p{L}\p{N}]/gu, '').length >= 12 && !isFillerLine(sentence) && !isSloppyTitle(sentence));
  if (!sentences.length) return null;
  // Prefer a full, specific line; a question or exclamation only wins when it says something.
  const score = (sentence: string, index: number) => (/[!?]$/.test(sentence) && sentence.length >= 25 ? 2 : 0)
    // Over 70 letters the title is cut off mid-thought, so a line that fits whole goes first.
    + (sentence.length > 71 ? -1 : sentence.length >= 30 ? 2 : sentence.length >= 20 ? 1 : 0)
    + (/\d/.test(sentence) ? 1 : 0)
    - index * 0.1;
  const best = sentences.map((sentence, index) => ({ sentence, value: score(sentence, index) }))
    .sort((a, b) => b.value - a.value)[0]!.sentence;
  let title = best.charAt(0).toUpperCase() + best.slice(1);
  if (title.length > 70) title = `${title.slice(0, 70).replace(/\s+\S*$/, '').replace(/[,;:\s]+$/, '')}…`;
  return title.replace(/\.$/, '');
}

/** A title for one clip from what is said in it, or the recording's title when nothing usable is said. */
export function clipTitle(transcript: string, sourceTitle: string) {
  return speechTitle(transcript) ?? sourceTitle.slice(0, MAX_TITLE);
}

/** Position in the recording as 1:02:03 (or 4:05 under an hour). */
function clock(sec: number) {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

const MOMENT_SUFFIX = / · \d+(?::\d\d){1,2}$/;

/**
 * Title for a clip with no usable speech: the recording's title and where the moment starts in it
 * ("FORTNITE TOURNAMENT · 1:42:07"). Each moment gets its own title instead of "<recording> (part 7)".
 */
export function momentTitle(sourceTitle: string, startSec: number) {
  const suffix = ` · ${clock(startSec)}`;
  const room = MAX_TITLE - suffix.length;
  let base = sourceTitle.replace(/\s+/g, ' ').trim();
  if (base.length > room) base = base.slice(0, room).replace(/\s+\S*$/, '');
  base = base.replace(/[\s,;:|·-]+$/u, '');
  return `${base || 'Clip'}${suffix}`;
}

/**
 * Whether a clip's title is the stand-in made from its recording's title (no usable speech when it was
 * picked): the recording title itself, with a part number (older clips), or with the moment's position.
 */
export function isRecordingTitleFallback(title: string, sourceTitle: string) {
  const legacy = sourceTitle.slice(0, MAX_TITLE);
  if (title === legacy || title.replace(/ \(part \d+\)$/, '') === legacy) return true;
  if (!MOMENT_SUFFIX.test(title)) return false;
  const base = title.replace(MOMENT_SUFFIX, '');
  return base === 'Clip' || (base.length > 0 && sourceTitle.replace(/\s+/g, ' ').trim().startsWith(base));
}

/** `title`, or `title (part N)` with the lowest N that no other clip of the recording uses. */
export function uniqueTitle(title: string, taken: ReadonlySet<string>) {
  if (!taken.has(title)) return title;
  for (let part = 2; ; part++) {
    const candidate = `${title} (part ${part})`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Posts no person has approved yet: their caption still follows the clip's title. */
const RETITLE_POST_STATUSES = ['BLOCKED', 'AWAITING_APPROVAL'];

/**
 * After a render transcribed the clip, replace a stand-in title (recording title, no speech found when the
 * clip was picked) with a line from the new transcript, and carry it into captions of posts nobody approved
 * yet. A title a person changed is left alone (compare-and-set on the old title). Returns the new title.
 */
export async function retitleFromSpeech(tx: Prisma.TransactionClient,
  clip: Pick<ClipJob, 'id' | 'title' | 'sourceVideoId'>, transcript: string): Promise<string | null> {
  if (!clip.sourceVideoId) return null;
  const spoken = speechTitle(transcript);
  if (!spoken) return null;
  const source = await tx.channelVideo.findUnique({ where: { id: clip.sourceVideoId }, select: { title: true } });
  if (!source || !isRecordingTitleFallback(clip.title, source.title)) return null;
  const siblings = await tx.clipJob.findMany({
    where: { sourceVideoId: clip.sourceVideoId, id: { not: clip.id } }, select: { title: true },
  });
  const title = uniqueTitle(spoken, new Set(siblings.map((sibling) => sibling.title)));
  const renamed = await tx.clipJob.updateMany({ where: { id: clip.id, title: clip.title }, data: { title } });
  if (!renamed.count) return null;
  const posts = await tx.publishPost.findMany({
    where: { clipJobId: clip.id, status: { in: RETITLE_POST_STATUSES } },
    select: { id: true, platform: true, captionText: true, clipJob: { select: { durationSec: true } } },
  });
  for (const post of posts) {
    if (!post.captionText.includes(clip.title)) continue;
    const captionText = post.captionText.replace(clip.title, title);
    // A longer caption that the platform would reject keeps the old one.
    if (!validatePostForPlatform({ platform: post.platform, durationSec: post.clipJob.durationSec, captionText }).valid) continue;
    await tx.publishPost.updateMany({
      where: { id: post.id, captionText: post.captionText, status: { in: RETITLE_POST_STATUSES } }, data: { captionText },
    });
  }
  return title;
}
