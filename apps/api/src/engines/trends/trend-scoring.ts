/**
 * Picks the search-trend terms that fit one clip. Everything here is deterministic: the same trends and the
 * same clip always give the same terms in the same order, and nothing calls a language model.
 */

/**
 * Where a term came from. RISING and BREAKOUT are Google Trends' "Rising" related queries (BREAKOUT is growth
 * above 5,000%), TOP its "Top" related queries, SUGGEST a YouTube search suggestion (no growth figure).
 */
export type TrendKind = 'BREAKOUT' | 'RISING' | 'TOP' | 'SUGGEST';

export type TrendTerm = {
  query: string;
  kind: TrendKind;
  /** RISING: growth in percent (2200 for "+2,200%"). TOP: relative interest 0-100. SUGGEST: 100 down by rank. */
  value: number;
};

export type ClipForTrends = {
  transcript: string;
  title: string;
  /** The detected moment's category (FUNNY, REACTION, GAMEPLAY ...), when known. */
  category?: string | null | undefined;
};

export type ScoredTrendTerm = TrendTerm & {
  /** The words of the term without the creator's name ("china" for "ishowspeed china"). */
  topic: string;
  score: number;
  /** Which of the topic's words the clip says or shows in its title. */
  matched: string[];
};

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'he', 'her', 'his', 'i', 'in', 'is', 'it',
  'its', 'me', 'my', 'of', 'on', 'or', 'she', 'so', 'that', 'the', 'their', 'them', 'they', 'this', 'to', 'was', 'we',
  'with', 'you', 'your', 'vs', 'ft', 'feat',
  // Said in almost every clip, so they never show that a search is about this one ("speed up" for a creator named Speed).
  'up', 'down', 'out', 'off', 'over', 'now', 'go', 'get', 'got', 'no', 'not', 'do', 'did', 'does', 'can', 'all', 'just', 'like', 'one',
  'what', 'who', 'how', 'why', 'when', 'where', 'im', 'if', 'but', 'there', 'here', 'really',
]);

/**
 * Topics that only restate the kind of video ("ishowspeed live", "ishowspeed funny moments"). They say nothing
 * about this clip, so they never count as a match on their own.
 */
const GENERIC = new Set([
  'live', 'stream', 'streams', 'streaming', 'video', 'videos', 'clip', 'clips', 'short', 'shorts', 'moment', 'moments',
  'funny', 'highlight', 'highlights', 'new', 'latest', 'today', 'full', 'vod', 'channel', 'youtube', 'twitch', 'kick',
  'tiktok', 'reaction', 'reacts', 'compilation', 'best', 'sleep', '2024', '2025', '2026', '2027',
]);

/**
 * Words that turn a trend into a claim about a real person's life (a death, an arrest, a leak, a marriage). A
 * clip that happens to say "dead" or "married" must not be captioned as if it confirmed a rumour, so terms with
 * these words are never used.
 */
const UNSAFE = new Set([
  'dead', 'death', 'died', 'dies', 'die', 'killed', 'arrest', 'arrested', 'jail', 'prison', 'leak', 'leaked', 'leaks',
  'nude', 'nudes', 'naked', 'sex', 'porn', 'onlyfans', 'banned', 'ban', 'lawsuit', 'sued', 'scandal', 'abuse', 'cancer',
  'hospital', 'accident', 'shot', 'shooting', 'racist', 'girlfriend', 'boyfriend', 'pregnant', 'divorce',
  'married', 'wife', 'husband', 'address', 'phone', 'house', 'net', 'worth', 'age', 'height',
]);

/** Words that suit a moment category, so a GAMEPLAY clip leans to "gta 6" and a FUNNY one to "song". */
const CATEGORY_WORDS: Record<string, readonly string[]> = {
  GAMEPLAY: ['game', 'games', 'gaming', 'gta', 'minecraft', 'fortnite', 'fifa', 'fc', 'roblox', 'valorant', 'cod', 'warzone', 'speedrun', 'horror'],
  FUNNY: ['song', 'meme', 'prank', 'dance', 'rage', 'scream', 'bark', 'laugh'],
  REACTION: ['react', 'meets', 'meeting'],
  EMOTIONAL: ['cry', 'crying', 'tribute', 'goodbye', 'family', 'mom', 'dad'],
  ANNOUNCEMENT: ['announce', 'announced', 'tour', 'album', 'release', 'awards', 'collab', 'signing'],
  STORY: ['story', 'trip', 'tour', 'travel', 'visit', 'visits'],
  TUTORIAL: ['how', 'guide', 'setup', 'tips'],
  INSIGHT: ['interview', 'podcast', 'talk', 'talks', 'speaking'],
  HOT_TAKE: ['debate', 'beef', 'roast', 'diss'],
};

/** Lowercase words of a text, with apostrophes dropped ("speed's" -> "speeds"). */
export function words(text: string): string[] {
  return text.toLowerCase().normalize('NFKC').replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** A rough stem so "speaking" matches "speak" and "robots" matches "robot". */
export function stem(word: string): string {
  if (/^\d+$/.test(word) || word.length <= 3) return word;
  for (const suffix of ['ing', 'ies', 'ed', 'es', 's']) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
      return suffix === 'ies' ? `${word.slice(0, -3)}y` : word.slice(0, -suffix.length);
    }
  }
  return word;
}

/**
 * The parts of a creator's name to take out of a trend query: the name as one word ("ishowspeed"), each of its
 * longer words ("show", "speed" for "I Show Speed") and the same for any alias (the channel handle).
 */
export function creatorNameWords(names: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const name of names) {
    const parts = words(name.replace(/^@/, ''));
    if (!parts.length) continue;
    out.add(parts.join(''));
    for (const part of parts) if (part.length >= 3) out.add(part);
  }
  return out;
}

/** A search longer than this reads as a sentence, in a title or as one hashtag. */
const MAX_QUERY_WORDS = 5;
const MAX_QUERY_LETTERS = 28;
/** A one-word name this short is often an everyday word or part of another name ("speed", "lacy", "core"). */
const SHORT_NAME = 5;

/**
 * Whether a search can be about this creator and is short enough to write in a caption. For a short one-word name
 * the search must start with it: "speed robot" may be about Speed, "need for speed" and "steve lacy" are not.
 * `creatorNames` has the display name first.
 */
export function usableQuery(query: string, creatorNames: readonly string[]): boolean {
  const queryWords = words(query);
  if (!queryWords.length || queryWords.length > MAX_QUERY_WORDS || queryWords.join('').length > MAX_QUERY_LETTERS) return false;
  const name = words((creatorNames[0] ?? '').replace(/^@/, ''));
  if (name.length !== 1 || name[0]!.length > SHORT_NAME) return true;
  return !queryWords.includes(name[0]!) || queryWords[0] === name[0];
}

/** Searches about a creator's clips in general: true of any clip, and people do type them. */
const CLIP_WORDS = new Set(['clip', 'clips', 'short', 'shorts', 'highlight', 'highlights', 'moment', 'moments', 'best']);

/**
 * Searches that fit any clip of the creator ("jynxzi clips", "ishowspeed funny moments"), as people search them.
 * "Funny" only goes on a funny clip.
 */
export function generalSearches(terms: readonly TrendTerm[], creatorNames: readonly string[], category?: string | null): string[] {
  const nameWords = creatorNameWords(creatorNames);
  return [...new Set(terms.filter((term) => {
    if (!usableQuery(term.query, creatorNames)) return false;
    const queryWords = words(term.query);
    const topic = topicWords(term.query, nameWords);
    return topic.length > 0 && topic.length < queryWords.length
      && topic.every((word) => CLIP_WORDS.has(word) || (word === 'funny' && category === 'FUNNY')) && topic.some((word) => CLIP_WORDS.has(word));
  }).map((term) => term.query))].slice(0, 3);
}

/** The topic of a query once the creator's name and filler are removed: "world cup ishowspeed" -> ["world", "cup"]. */
export function topicWords(query: string, nameWords: ReadonlySet<string>): string[] {
  // A part of the name on its own ("speed" in "ishowspeed") is a nickname, not a topic.
  const partOfName = (word: string) => word.length >= 4 && [...nameWords].some((name) => name.length > word.length && name.includes(word));
  return words(query).filter((word) => !nameWords.has(word) && !partOfName(word) && !STOPWORDS.has(word));
}

/** How much a term's source says it is taking off right now: Breakout above Rising above Top above suggestions. */
export function kindWeight(term: Pick<TrendTerm, 'kind' | 'value'>): number {
  switch (term.kind) {
    case 'BREAKOUT': return 2;
    case 'RISING': {
      // +100% adds nothing extra, +1,000% 0.25, +10,000% 0.5 (the cap).
      const growth = Math.max(0, Math.log10(Math.max(term.value, 100) / 100)) / 4;
      return 1.4 + Math.min(0.5, growth);
    }
    case 'TOP': return 1 + Math.min(100, Math.max(0, term.value)) / 400;
    default: return 0.8 + Math.min(100, Math.max(0, term.value)) / 500;
  }
}

/**
 * Scores every trend term against a clip and returns those that fit it, best first. A term fits when the clip
 * says, or its title contains, at least one of the term's specific topic words; a term whose topic is only generic
 * ("live", "funny moments") never fits on its own. Unsafe terms (claims about a real person's life) are dropped,
 * as are any containing one of `blockedWords` (the creator's banned keywords).
 */
export function scoreTrendTerms(params: {
  terms: readonly TrendTerm[];
  clip: ClipForTrends;
  creatorNames: readonly string[];
  blockedWords?: readonly string[];
}): ScoredTrendTerm[] {
  const nameWords = creatorNameWords(params.creatorNames);
  const titleWords = words(params.clip.title);
  const titleStems = new Set(titleWords.map(stem));
  const transcriptWords = words(params.clip.transcript);
  const transcriptStems = new Map<string, number>();
  for (const word of transcriptWords) transcriptStems.set(stem(word), (transcriptStems.get(stem(word)) ?? 0) + 1);
  const transcriptText = ` ${transcriptWords.map(stem).join(' ')} `;
  const titleText = ` ${titleWords.map(stem).join(' ')} `;
  const blocked = (params.blockedWords ?? []).map((word) => words(word).join(' ')).filter(Boolean);
  const categoryStems = new Set((CATEGORY_WORDS[params.clip.category ?? ''] ?? []).map(stem));

  const best = new Map<string, ScoredTrendTerm>();
  for (const term of params.terms) {
    const queryWords = words(term.query);
    if (queryWords.some((word) => UNSAFE.has(word))) continue;
    const queryText = ` ${queryWords.join(' ')} `;
    if (blocked.some((word) => queryText.includes(` ${word} `)) || !usableQuery(term.query, params.creatorNames)) continue;
    const topic = topicWords(term.query, nameWords);
    const specific = topic.filter((word) => !GENERIC.has(word));
    if (!specific.length) continue;

    const matched = specific.filter((word) => titleStems.has(stem(word)) || transcriptStems.has(stem(word)));
    if (!matched.length) continue;
    const coverage = matched.length / specific.length;
    const phrase = ` ${specific.map(stem).join(' ')} `;
    const phraseBonus = specific.length > 1 && (transcriptText.includes(phrase) || titleText.includes(phrase)) ? 0.5 : 0;
    const titleBonus = matched.some((word) => titleStems.has(stem(word))) ? 0.3 : 0;
    // Said more than once is a stronger sign the clip is about it; capped so a repeated word cannot dominate.
    const mentions = matched.reduce((sum, word) => sum + (transcriptStems.get(stem(word)) ?? 0), 0);
    const repeatBonus = Math.min(0.3, Math.max(0, mentions - 1) * 0.1);
    const categoryBonus = specific.some((word) => categoryStems.has(stem(word))) ? 0.2 : 0;
    // A partly matched multi-word topic ("game awards" from just "game") is a weak fit.
    const fit = coverage === 1 ? 1 : coverage * 0.5;
    const score = Math.round(kindWeight(term) * (fit + phraseBonus + titleBonus + repeatBonus + categoryBonus) * 1000) / 1000;
    const key = specific.map(stem).join(' ');
    const scored: ScoredTrendTerm = { ...term, topic: topic.join(' '), score, matched };
    const previous = best.get(key);
    if (!previous || previous.score < score) best.set(key, scored);
  }
  return [...best.values()].sort((a, b) => b.score - a.score || a.query.localeCompare(b.query));
}
