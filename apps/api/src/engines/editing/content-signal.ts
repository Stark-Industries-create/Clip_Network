/**
 * What the words of a moment say about it, for the rules ranker (docs/ENGINE_SOTA_PLAN.md, F).
 *
 * Without a model, selectHighlight ranks windows on their shape (a whole thought, a question answered, a payoff
 * word, a hook) and the shared analysis scored every text the same (50), so a dull explanation and a story that ends
 * in laughter tied on content. contentSpark adds a small, capped amount for what people clip: laughter written into
 * the transcript, surprise and disbelief, a story being told, and concrete stakes. English first, plus laughter
 * spelled the way other languages write it. On only with RULES_CONTENT_SIGNAL=on until a reviewed set shows it helps.
 */

/** Laughter as transcribers and people write it: [laughter], (laughs), hahaha, jajaja, kkkk, lol, lmao. */
const LAUGHTER = /\[(?:laugh|laughter|laughing|laughs)[^\]]*\]|\((?:laugh|laughs|laughter|laughing)\)|\b(?:ha){2,}h?\b|\b(?:ja){2,}\b|\b(?:he){3,}\b|\bk{4,}\b|\blo+l\b|\blmf?ao+\b|\brofl\b/i;
/** Surprise, disbelief and hype. */
const SURPRISE = /\b(?:oh my god|oh my gosh|omg|no way|what the (?:hell|heck|fuck)|wtf|holy (?:shit|crap|cow|moly)|are you (?:serious|kidding)|i can'?t believe|unbelievable|insane|let'?s go+|clutch)\b/i;
/** A story or a reveal being told. */
const STORY = /\b(?:true story|one time|so i was|i never told|never told anyone|the craziest|you won'?t believe|plot twist|turns out|long story short|what happened was)\b/i;
/** Concrete stakes: money and big numbers. */
const STAKES = /[$€£]\s?\d|\b\d+(?:[.,]\d+)?\s?(?:k|grand|thousand|million|billion|percent|%)(?![a-z])/i;

/** The same moments in Portuguese: rsrs laughter, surprise, a story, reais and big numbers. */
// Every keyword starts with an ASCII letter, so \b works in front; the end check covers accented letters.
const LAUGHTER_PT = /\b(?:rs){2,}(?![a-zà-ÿ])|\[(?:risos?|rindo)[^\]]*\]|\((?:risos?|rindo)\)/i;
const SURPRISE_PT = /\b(?:meu deus|nossa senhora|não acredito|tá de brincadeira|caramba|caraca|que isso|mano do céu|socorro|bora+)(?![a-zà-ÿ])/i;
const STORY_PT = /\b(?:história real|uma vez eu|aí eu|nunca contei|o mais louco|você não vai acreditar|acabou que|resumindo|o que aconteceu foi)(?![a-zà-ÿ])/i;
const STAKES_PT = /R\$\s?\d|\b\d+(?:[.,]\d+)?\s?(?:mil|milh[õo]es|milh[ãa]o|bilh[õo]es|por cento)(?![a-zà-ÿ])/i;

export const CONTENT_SPARK_MAX = 12;

/** 0 to CONTENT_SPARK_MAX: laughter 4, surprise 3, story 3, stakes 2. */
export function contentSpark(text: string): number {
  if (!text) return 0;
  const spark = (LAUGHTER.test(text) || LAUGHTER_PT.test(text) ? 4 : 0) + (SURPRISE.test(text) || SURPRISE_PT.test(text) ? 3 : 0) +
    (STORY.test(text) || STORY_PT.test(text) ? 3 : 0) + (STAKES.test(text) || STAKES_PT.test(text) ? 2 : 0);
  return Math.min(CONTENT_SPARK_MAX, spark);
}

export function contentSignalEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env['RULES_CONTENT_SIGNAL']?.trim().toLowerCase() === 'on';
}

/** The score shared analyses rank with: the same base for every text, plus its spark when the signal is on. */
export function sharedScore(base: number, enabled = contentSignalEnabled()): (text: string) => number {
  return enabled ? (text) => base + contentSpark(text) : () => base;
}
