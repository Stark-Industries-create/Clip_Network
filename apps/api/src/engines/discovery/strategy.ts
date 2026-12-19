/**
 * What a creator wants made from a recording: the best moments overall, or one kind of moment (topics, stories,
 * teaching, funny), or a plain-English ask ("find the ten funniest moments", "every discussion about AI").
 *
 * The strategy steers which moments are picked; it never changes what was said. Without a language model the ask
 * is read by `parseAsk` (a small set of patterns); with one, the same structure is filled by the model. Moments are
 * scored for a mode from the words spoken (`strategyFit`), which works on any transcript and costs nothing.
 */

import { STRATEGY_MODES, type ContentStrategy } from '@clip-network/shared';

export { STRATEGY_MODES, type ContentStrategy };
export type StrategyMode = ContentStrategy['mode'];

/** Plain-English labels, as the creator sees them. */
export const STRATEGY_LABELS: Readonly<Record<StrategyMode, string>> = {
  BEST: 'Best moments',
  TOPICS: 'One clip per topic',
  STORIES: 'Stories',
  TEACHING: 'Lessons and advice',
  FUNNY: 'Funny moments',
};

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30,
};

/** Words in an ask that name a kind of moment, strongest first. */
const MODE_WORDS: readonly [StrategyMode, RegExp][] = [
  ['FUNNY', /\b(funn(y|iest)|hilarious|jokes?|laugh(s|ing|ter)?|comedy|comedic|memes?|reactions?|entertaining)\b/],
  ['STORIES', /\b(stor(y|ies)|storytelling|anecdotes?|cinematic|journey|experiences?)\b/],
  ['TEACHING', /\b(educational|lessons?|learn(ing)?|advice|tips?|teach(ing)?|explain(s|ed|ing|er|ers)?|how[- ]to|tutorials?|insights?|frameworks?|valuable)\b/],
  ['TOPICS', /\b(topics?|subjects?|discussions?|every (time|discussion|mention)|everything|whenever)\b/],
];

/** Words that never name a subject on their own. */
const NOT_A_TOPIC = new Set(['the', 'a', 'an', 'this', 'that', 'it', 'them', 'all', 'every', 'clips', 'clip', 'moments', 'video', 'tiktok', 'shorts', 'reels', 'youtube', 'instagram']);

/**
 * Reads a creator's ask into a strategy: the kind of moment, how many, and the subjects. "Find the ten funniest
 * moments" is FUNNY with a count of 10; "Extract every discussion about artificial intelligence" is TOPICS on
 * "artificial intelligence"; anything not understood is BEST, with the words kept.
 */
export function parseAsk(ask: string): ContentStrategy {
  const text = ask.trim().replace(/\s+/g, ' ');
  const lower = text.toLowerCase();
  const digits = lower.match(/\b(\d{1,2})\b(?![-\s]?(part|parts|episodes?|min|minutes?|sec|seconds?|s)\b)/);
  const word = lower.match(new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join('|')})\\b(?![-\\s]?(part|parts|episodes?)\\b)`));
  const count = digits ? Number(digits[1]) : word ? NUMBER_WORDS[word[1]!] : undefined;
  const about = lower.match(/\b(?:about|on|around|regarding|related to|mentions? of)\s+([^.,;!?]+)/);
  const topics = about
    ? about[1]!.split(/\s*(?:,|\band\b|\bor\b|&)\s*/).map((t) => t.trim().replace(/^(the|a|an)\s+/, ''))
      .filter((t) => t.length >= 2 && !NOT_A_TOPIC.has(t)).map((t) => t.slice(0, 60).trim()).slice(0, 5)
    : [];
  const named = MODE_WORDS.find(([, pattern]) => pattern.test(lower))?.[0];
  // A subject without another kind of moment named means "clips about this subject".
  const mode: StrategyMode = named ?? (topics.length ? 'TOPICS' : 'BEST');
  return {
    mode,
    ...(text ? { ask: text.slice(0, 300) } : {}),
    ...(count && count > 0 ? { count: Math.min(count, 30) } : {}),
    ...(topics.length ? { topics } : {}),
  };
}

/**
 * The strategy to store for a run: a picked kind of moment, the creator's own words, or both. Words fill in what the
 * pick leaves open (the count, the subjects, and the kind when the pick is the default); a pick of a kind wins over
 * the words. Null when nothing was asked beyond the default.
 */
export function resolveStrategy(input: Partial<ContentStrategy> | null | undefined): ContentStrategy | null {
  const ask = input?.ask?.trim();
  const parsed = ask ? parseAsk(ask) : null;
  const mode = input?.mode && input.mode !== 'BEST' ? input.mode : parsed?.mode ?? 'BEST';
  const strategy: ContentStrategy = {
    mode,
    ...(parsed?.ask ? { ask: parsed.ask } : {}),
    // A count or subjects given as such win over the ones read from the words.
    ...(input?.count ?? parsed?.count ? { count: input?.count ?? parsed?.count } : {}),
    ...(input?.topics?.length ? { topics: input.topics } : parsed?.topics?.length ? { topics: parsed.topics } : {}),
  };
  return strategy.mode === 'BEST' && !strategy.ask && !strategy.count && !strategy.topics ? null : strategy;
}

/** Spoken cues for each kind of moment: phrases a person uses when telling a story, teaching, or being funny. */
const FIT_CUES: Readonly<Record<Exclude<StrategyMode, 'BEST' | 'TOPICS'>, RegExp>> = {
  FUNNY: /\b(ha(ha)+|lol|laugh(ing|s|ed)?|funny|hilarious|joke|kidding|crazy|insane|ridiculous|i was like|no way|dude|bro)\b|\[(laughter|laughs)\]|\((laughs|laughter)\)/g,
  STORIES: /\b(i remember|when i was|one day|years ago|back then|story|happened|at that time|that night|i was (like|just|in|at)|and then|so then|turned out|suddenly|the first time)\b/g,
  TEACHING: /\b(how to|the (key|secret|reason|trick|rule|mistake|problem) (is|was)|here'?s (how|why|what|the)|step (one|two|1|2)|first(ly)?,|second(ly)?,|you (should|need to|have to|must)|the way to|means that|in other words|for example|framework|principle|lesson|advice|tip)\b/g,
};

/** Common short forms, so "AI" finds "artificial intelligence" and the other way round. */
const TOPIC_ALIASES: Readonly<Record<string, readonly string[]>> = {
  ai: ['ai', 'artificial intelligence', 'machine learning', 'chatgpt', 'gpt', 'llm', 'model', 'models', 'nvidia', 'openai'],
  'artificial intelligence': ['ai', 'artificial intelligence', 'machine learning', 'chatgpt', 'llm'],
  money: ['money', 'rich', 'wealth', 'invest', 'investing', 'salary', 'income', 'crore', 'lakh', 'dollars'],
  business: ['business', 'startup', 'company', 'founder', 'customers', 'revenue', 'market'],
  health: ['health', 'fitness', 'sleep', 'diet', 'workout', 'body'],
};

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, (char) => `\\${char}`);
}

function topicTerms(topic: string) {
  const key = topic.toLowerCase();
  return TOPIC_ALIASES[key] ?? [key];
}

/**
 * How well a moment's words fit the strategy, from 0 (not at all) to 1. BEST is always 1: every moment is in play.
 * TOPICS needs the subject to be spoken (a topic strategy without subjects accepts any moment). The other modes count
 * their spoken cues per hundred words, so a long moment is not favoured for being long.
 */
export function strategyFit(strategy: ContentStrategy, text: string): number {
  const lower = ` ${text.toLowerCase()} `;
  const words = Math.max(1, (lower.match(/[\p{L}\p{N}']+/gu) ?? []).length);
  const topics = strategy.topics ?? [];
  const onTopic = topics.length
    ? Math.min(1, topics.reduce((sum, topic) => sum + topicTerms(topic).reduce((hits, term) =>
      hits + (lower.match(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(term)}(?![\\p{L}\\p{N}])`, 'gu'))?.length ?? 0), 0), 0) / 2)
    : 1;
  if (strategy.mode === 'BEST' || strategy.mode === 'TOPICS') return topics.length ? onTopic : 1;
  const cues = lower.match(FIT_CUES[strategy.mode])?.length ?? 0;
  const fit = Math.min(1, (cues * 100) / words / 2.5);
  return topics.length ? fit * onTopic : fit;
}

/**
 * The score a moment is ranked by under a strategy: its own score, lifted by how well it fits. A moment that does not
 * fit at all keeps a fifth of its score, so a recording with few such moments still yields its best ones instead of
 * nothing.
 */
export function strategyScore(strategy: ContentStrategy | null | undefined, baseScore: number, text: string): number {
  if (!strategy || (strategy.mode === 'BEST' && !strategy.topics?.length)) return baseScore;
  return baseScore * (0.2 + 0.8 * strategyFit(strategy, text));
}
