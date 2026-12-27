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
/** One to five words said again right after themselves, any number of times. */
const STUTTER = /(?<![\p{L}\p{N}'])((?:[\p{L}\p{N}']+ ){0,4}[\p{L}\p{N}']+)(?:,? \1)+(?![\p{L}\p{N}'])/giu;

/** "Like" said as a pause: between commas, before a number, or between the same word twice ("what like what"). */
const withoutLike = (sentence: string) => sentence
  .replace(/,\s*like,\s*/gi, ' ').replace(/\b([\p{L}']+) like \1\b/giu, '$1').replace(/\b(last|next|about|over|for|in) like (?=\d)/gi, '$1 ');

/** Words a title can hold without saying what the clip is about. */
const VAGUE = new Set(('a an and are as at be been being but by can could did do does doing done down else ever feel for from get getting go going gonna got had has '
  + 'have having he her here hers him his how i if in interesting into is it its just kind know let like look lot made make maybe me mean mine more most much my '
  + 'no not now of oh ok okay on one or our out over probably really right said same say see she should so some something sort stuff such thank thanks that the '
  + 'their them then there these they thing things think this those to too up us use used very want wanna was way we well were what when where which who why will '
  + 'with would yeah yes you your certain about any yourself myself himself herself listen take come came guys guy people first ones start watching time anything everything because cuz still even also only good great nice').split(' '));

/** How many different words of a line tell what it is about ("Would you be down for it?" has none). */
export function tellingWords(sentence: string) {
  // A name says most of all; it is written with a capital inside the line.
  const names = (sentence.match(/(?<=[\p{L}\p{N},]\s)\p{Lu}[\p{L}\p{N}-]{2,}/gu) ?? []).filter((word) => !VAGUE.has(word.toLowerCase())).length;
  return Math.min(2, names) + new Set((sentence.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [])
    .map((word) => word.replace(/['’](?:s|re|m|ve|ll|d|t)$/u, '').replace(/n$/u, (n, at: number, whole: string) => (/(?:do|does|did|is|was|ca|wo|have)n$/.test(whole) ? '' : n)))
    .filter((word) => word.length > 1 && !VAGUE.has(word))).size;
}

/** Captions write shouting in capitals; inside a normal line ("I show him TRYING TO GET OUT") a title does not. */
function calmCapitals(sentence: string) {
  const letters = sentence.replace(/[^\p{L}]/gu, '');
  if (!/\p{Ll}/u.test(letters)) return sentence;
  return sentence.replace(/(?<![\p{L}\p{N}])\p{Lu}[\p{Lu}'’]+(?:[\s,]+\p{Lu}[\p{Lu}'’]*)+(?![\p{L}\p{N}])/gu, (run) => (
    // Two short names side by side (NBA, GTA) are not shouting.
    run.split(/[\s,]+/).every((word) => word.length <= 3) && run.split(/[\s,]+/).length <= 2 ? run
      : run.toLowerCase().replace(/(?<![\p{L}'’])i(?![\p{L}])/gu, 'I')));
}

/** Swearing and sexual lines: they stay in the clip, but a title with one is hidden or limited where it is posted. */
const COARSE = /\b(?:(?:mother)?fuck\p{L}*|shit\p{L}*|bullshit|bitch\p{L}*|cunts?|dicks?|cocks?|puss(?:y|ies)|whores?|sluts?|nigg\p{L}*|fagg?\p{L}*|porn\p{L}*|horny|cum|jerk\p{L}* off|rap(?:e|ed|ist))\b|\[\s*_+\s*\]/iu;
/** A streamer thanking or reading out supporters: said in every stream, about nothing in the clip. */
const SUPPORTER_LINE = /\b(?:thank(?:s| you)|appreciate|welcome)\b.*\b(?:months?|subs?|subscri\p{L}*|gift(?:ed|ing)?|prime|bits|raid|dono|donation|super ?chat|follow)\b|\b(?:gifted|subbed|resubbed)\b|\btier (?:one|two|three|\d)\b/iu;
/** Lines that only finish something said before them ("Because he will...", "Or is it..."). */
const LEANS_BACK = /^(?:because|['’]?cause|cuz|which|then|or|than|['’]?till?|until)\b/i;

/**
 * Signs that a line was not said, or not heard, as one sentence. Such a line reads as nonsense out of the clip, so
 * it is never the title; when nothing else was said the recording's title stands in. Kept to what is wrong in any
 * English sentence, so an odd but whole line ("I don't know what I've turned this into") stays.
 */
const BROKEN = [
  // Two sentences run together: a capital that starts a new one in the middle ("What does he What he wants").
  /\p{Ll} (?:What|How|Why|Where|When|He|She|They|We|That|There|And|But|Oh|So|Is|Do|Come|Look|Let|Yeah|Okay|Alright|Hey|Yo|No|It['’]s)\b/u,
  // A subject straight after another ("how you I'm going to", "that they that you ended up").
  /\b(?:how|why|you|he|she|we|they) (?:i['’](?:m|ll|ve|d)|you['’]re|we['’]re|they['’]re)\b/i,
  /\bthat (?:i|you|he|she|we|they|it) that (?:i|you|he|she|we|they|it)\b/i,
  // Broken off and started again ("That's-- that was", "like I'm just, but").
  /[\p{L}'’]\s?(?:--|—)\s?\p{L}/u,
  /\b(?:the|an|my|your|our|their|i['’]m just|it['’]s just)\s*,/i,
  // Stops before its point ("it's just like..", "and then I went to the").
  /(?:\.{2,}|…)$/,
  /\b(?:the|an|my|your|our|their|and|but|because|it['’]s just like|i['’]m just)[.?!]?$/i,
  // "A three minutes".
  /\ba (?:two|three|four|five|six|seven|eight|nine|ten) \p{L}+s[.?!]?$/iu,
];
/** Openings that lead nowhere: the speaker is still looking for the sentence. */
const SEARCHING = /^(?:i don['’]t know(?:,| (?:is|are|like|if it)\b)|i think just\b)/i;

/** Whether a line is a broken-off or misheard sentence. Title Case lines are left alone: their capitals mean nothing. */
export function isBrokenLine(sentence: string) {
  const words = sentence.split(' ').filter((word) => /^\p{L}/u.test(word));
  const titleCase = words.length > 0 && words.filter((word) => /^\p{Lu}/u.test(word)).length > words.length / 2;
  if (BROKEN.some((sign, index) => !(index === 0 && titleCase) && sign.test(sentence))) return true;
  // A long read-out sentence may well name its subject three times.
  if (sentence.length > 100) return false;
  // The same telling word three times is someone looking for words ("that exact like not exact same board but that exact").
  const counts = new Map<string, number>();
  for (const word of sentence.toLowerCase().match(/[\p{L}]{4,}/gu) ?? []) if (!VAGUE.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  return [...counts.values()].some((count) => count > 2);
}

export function speechTitle(transcript: string): string | null {
  const sentences = transcript
    // Caption tracks mark speaker changes with ">>" and sounds with [brackets]; neither belongs in a title.
    .replace(/>>+/g, ' ').replace(/\[(?!\s*_)[^\]]*\]/g, ' ')
    // A dash between spaces is a new speaker in subtitles ("- Nice. - Look at this"): their lines are never joined.
    .replace(/(^|[.!?])\s*[-–—]\s+/g, '$1 ').replace(/\s[-–—]\s+(?=\p{Lu})/gu, '. ').replace(INLINE_HESITATION, ' ').replace(/\s+/g, ' ').trim()
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.replace(/^[^\p{L}\p{N}]+/u, '').replace(LEADING_FILLER, '').replace(/^[^\p{L}\p{N}]+/u, '').trim())
    // Emoji never belong in a title, and a line of filler or one with generated-title vocabulary is not the clip's line.
    .map((sentence) => sentence.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').replace(/\s+/g, ' ').replace(/\s+([.,!?;:])/g, '$1').trim())
    // A stutter ("that was that was that was", "is is") is said once in a title; the clip's captions keep every word.
    .map((sentence) => calmCapitals(withoutLike(sentence).replace(STUTTER, '$1')))
    .filter((sentence) => sentence.replace(/[^\p{L}\p{N}]/gu, '').length >= 12 && !isFillerLine(sentence) && !isSloppyTitle(sentence));
  if (!sentences.length) return null;
  // A coarse or broken line is never the title: with nothing else said, the recording's own title stands in.
  const clean = sentences.filter((sentence) => !COARSE.test(sentence) && !isBrokenLine(sentence));
  if (!clean.length) return null;
  // Prefer a full, specific line; a question or exclamation only wins when it says something.
  const score = (sentence: string, index: number) => (/[!?]$/.test(sentence) && sentence.length >= 25 ? 2 : 0)
    // Over 70 letters the title is cut off mid-thought, so a line that fits whole goes first.
    + (sentence.length > 71 ? -3 : sentence.length >= 30 ? 2 : sentence.length >= 20 ? 1 : 0)
    + (/\d/.test(sentence) ? 1 : 0)
    // What it is about matters more than how it is punctuated.
    + Math.min(4, tellingWords(sentence)) * 0.75 - (tellingWords(sentence) < 2 ? 2 : 0)
    - (LEANS_BACK.test(sentence) ? 1.5 : 0) - (SUPPORTER_LINE.test(sentence) ? 6 : 0)
    - (SEARCHING.test(sentence) ? 3 : 0)
    // Many short pieces between commas are calls to someone, not a sentence ("All right, come on, Bear, last for…").
    - (sentence.split(',').length > 3 && sentence.length < 70 ? 1.5 : 0)
    - index * 0.1;
  const best = clean.map((sentence, index) => ({ sentence, value: score(sentence, index) }))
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
