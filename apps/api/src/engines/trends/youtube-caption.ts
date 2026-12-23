/**
 * The YouTube layout of a post's caption. YouTube takes a separate title and description; the caption keeps both
 * in one text: the first line is the video title, the rest the description (see integrations/direct-video.ts).
 *
 * Title: an emoji for the kind of moment, the headline, and about 3 hashtags, within YouTube's 100 characters.
 * Description: an emoji line about the moment, a line the clip says, a line naming the creator, then 10 to 12 hashtags.
 * Hashtags come from what the clip is about, most specific first: the creator's, posting rule's, campaign's and
 * trend tags already in the caption, the creator's name, what people search for with it, names and topics in the
 * title, the kind of moment, then common ones. YouTube may take down a video whose hashtags are not about it, so an
 * ordinary word of the title ("seen", "multiple") is never one.
 * Deterministic, like the rest of the caption: the same clip gets the same text.
 */
import { CATEGORY_LINES, stableIndex, YOUTUBE_TITLE } from './trend-caption.js';
import { personName } from './trend-source.js';

/** Hashtags in the title and in the description. YouTube ignores every hashtag on a video when it has more than 60. */
export const TITLE_HASHTAGS = 3;
export const DESCRIPTION_HASHTAGS = 12;

const EMOJI: Record<string, readonly string[]> = {
  FUNNY: ['😂', '🤣'], REACTION: ['😳', '😱'], GAMEPLAY: ['🎮', '🔥'], EMOTIONAL: ['🥹', '❤️'], STORY: ['📖', '👀'],
  HOT_TAKE: ['🔥', '🗣️'], INSIGHT: ['💡', '🧠'], TUTORIAL: ['🛠️', '📌'], ANNOUNCEMENT: ['📢', '🚨'], OTHER: ['⚡', '👀'],
};

const CATEGORY_TAGS: Record<string, readonly string[]> = {
  FUNNY: ['#funny', '#funnymoments'], REACTION: ['#reaction', '#reactions'], GAMEPLAY: ['#gaming', '#gameplay', '#gamingclips'],
  EMOTIONAL: ['#emotional', '#wholesome'], STORY: ['#storytime', '#story'], HOT_TAKE: ['#hottake', '#debate'],
  INSIGHT: ['#advice', '#podcast'], TUTORIAL: ['#tutorial', '#howto'], ANNOUNCEMENT: ['#news', '#announcement'], OTHER: [],
};

/** Common tags that are true of any clip; they fill the list last. Nothing about streams: many clips are not from one. */
const COMMON_TAGS = ['#shorts', '#clips', '#highlights', '#bestmoments', '#viralclips', '#shortsfeed', '#youtubeshorts', '#viral', '#trending'];

/** Subjects people browse by hashtag, taken from a title however it is written. */
const TOPICS = new Set(('fortnite minecraft roblox valorant gta gta5 gta6 warzone fifa chess poker football soccer basketball baseball '
  + 'cricket tennis golf boxing wrestling ufc mma nba nfl anime horror music song dance cooking food fitness gym travel fashion '
  + 'money business startup marketing crypto bitcoin investing psychology philosophy history science health relationships dating '
  + 'motivation china japan india america london paris dubai').split(' '));

const STOP_WORDS = new Set(('about above after again also always another because been before being cause could didnt does doing '
  + 'dont down even every from gonna gotta have here himself just know like look made make many more most much never only '
  + 'okay other over really right said same should some something still such than that thats their them then there these '
  + 'they thing think this those through very want wanna were what when where which while will with would yeah your youre').split(' '));

const ALL_EMOJI = /\p{Extended_Pictographic}/u;

function tag(text: string): string {
  return `#${text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')}`;
}

/** The headline (first line) without hashtags or emoji, the hashtags the caption carries in order, and its other lines. */
export function splitCaption(caption: string): { headline: string; tags: string[]; rest: string[] } {
  const tags = caption.match(/#[\p{L}\p{N}_]+/gu) ?? [];
  const lines = caption.split('\n')
    .map((line) => line.replace(/#[\p{L}\p{N}_]+/gu, '').replace(new RegExp(ALL_EMOJI.source, 'gu'), '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return { headline: lines[0] ?? '', tags, rest: lines.slice(1) };
}

/**
 * The words of a title that name something: a known subject, or a word with a capital inside a sentence ("Magnus",
 * "NBA"). In a title written all in capitals or With Every Word Capitalised, a capital says nothing.
 */
export function titleTopics(title: string): string[] {
  const all = title.split(/\s+/).filter(Boolean);
  const longer = all.filter((word) => /^\p{L}{4,}/u.test(word));
  const styled = longer.length > 2 && longer.filter((word) => /^\p{Lu}/u.test(word)).length > longer.length / 2;
  const out: string[] = [];
  all.forEach((word, i) => {
    const plain = word.replace(/['’]s$/i, '').replace(/[^\p{L}\p{N}]/gu, '');
    const key = plain.toLowerCase();
    const startsSentence = i === 0 || /[.!?:…"“|(]$/.test(all[i - 1]!) || /^["“(]/.test(word);
    const named = !styled && !startsSentence && plain.length >= 3 && /^\p{Lu}/u.test(plain) && !/['’]/.test(word.replace(/['’]s\W*$/i, ''))
      && !STOP_WORDS.has(key);
    if ((TOPICS.has(key) || named) && !out.includes(key)) out.push(key);
  });
  return out.slice(0, 4);
}

/** Hashtags that are about this clip, most specific first; may repeat. */
function clipTags(params: { given: readonly string[]; creatorName: string; category: string; title: string; searched?: readonly string[] }): string[] {
  const person = personName(params.creatorName);
  return [
    ...params.given,
    params.creatorName ? tag(params.creatorName) : '',
    person ? tag(person) : '',
    ...(params.searched ?? []),
    ...titleTopics(params.title).map(tag),
    ...(CATEGORY_TAGS[params.category] ?? []),
    person ? `${tag(person)}clips` : '',
  ];
}

/** 10 to 12 hashtags for a clip in small letters, most specific first, no repeats, none empty. */
export function youtubeHashtags(params: { given: readonly string[]; creatorName: string; category: string; title: string; searched?: readonly string[] }): string[] {
  const candidates = clipTags(params);
  // Clip-specific tags first; common ones fill what is left, so there are always 12.
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of candidates) {
    const key = candidate.toLowerCase();
    if (key.length < 3 || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  for (const candidate of COMMON_TAGS) {
    if (out.length >= DESCRIPTION_HASHTAGS) break;
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    out.push(candidate);
  }
  return out.slice(0, DESCRIPTION_HASHTAGS);
}

/** Hashtags a post is filled up to where fewer work better. Instagram takes at most 5; X reads best with few, so it is left alone. */
const FILL_TO: Record<string, number> = { TIKTOK: 5, INSTAGRAM_REELS: 5, FACEBOOK_REELS: 5 };

/** The caption with more hashtags about the clip after its own, up to what suits the platform. Never a common filler tag. */
export function fillHashtags(params: { caption: string; platform: string; creatorName: string; category?: string | null; title: string; searched?: readonly string[] }): string {
  const { tags } = splitCaption(params.caption);
  const seen = new Set(tags.map((given) => given.toLowerCase()));
  const extra: string[] = [];
  for (const candidate of clipTags({ ...params, given: [], category: params.category ?? 'OTHER' })) {
    const key = candidate.toLowerCase();
    if (seen.size >= (FILL_TO[params.platform] ?? 0)) break;
    if (key.length < 3 || seen.has(key)) continue;
    seen.add(key);
    extra.push(key);
  }
  return extra.length ? `${params.caption.trimEnd()} ${extra.join(' ')}` : params.caption;
}

/** "😂 Headline #a #b #c": drops hashtags, then shortens the headline, until it fits YouTube's title. */
export function youtubeTitle(emoji: string, headline: string, tags: readonly string[]): string {
  for (let count = Math.min(TITLE_HASHTAGS, tags.length); count >= 0; count--) {
    const line = [emoji, headline, ...tags.slice(0, count)].filter(Boolean).join(' ');
    if (line.length <= YOUTUBE_TITLE) return line;
  }
  const room = YOUTUBE_TITLE - emoji.length - 2;
  return `${emoji} ${headline.slice(0, room).replace(/\s+\S*$/, '')}…`;
}

/**
 * The caption in the YouTube layout, from the caption the other platforms' rules give (its headline and hashtags
 * are kept). `category` is the kind of moment (Highlight.category); `seed` keys the choice of emoji and line.
 */
export function youtubeCaption(params: { caption: string; title: string; creatorName: string; category?: string | null; seed: string; searched?: readonly string[];
  /** A line said in the clip, word for word and in quotation marks (clipQuote); empty when none is worth quoting. */
  quote?: string;
}): string {
  const category = params.category && EMOJI[params.category] ? params.category : 'OTHER';
  const { headline, tags: given, rest } = splitCaption(params.caption);
  const tags = youtubeHashtags({
    given, creatorName: params.creatorName, category, title: params.title || headline, ...(params.searched ? { searched: params.searched } : {}),
  });
  const emojis = EMOJI[category]!;
  const pick = stableIndex(`${params.seed}:emoji`, emojis.length);
  const title = youtubeTitle(emojis[pick]!, headline || params.title, tags);
  const lines = CATEGORY_LINES[category] ?? CATEGORY_LINES['OTHER']!;
  const about = `${emojis[(pick + 1) % emojis.length]} ${lines[stableIndex(`${params.seed}:line`, lines.length)]}`;
  const creator = params.creatorName ? `🎥 ${params.creatorName}. Follow for more clips.` : '🎥 Follow for more clips.';
  // Words a posting rule's layout adds (a link, a call to action) stay, in the description.
  // Not when a posting rule's layout quotes it already.
  const quote = params.quote && !params.caption.includes(params.quote) ? [params.quote] : [];
  return [title, '', about, ...quote, ...rest, creator, '', tags.join(' ')].join('\n');
}
