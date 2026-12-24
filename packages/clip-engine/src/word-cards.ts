import type { WordCardsLook } from '@clip-network/shared';
import { SENTENCE_END, timedWords, type TimedSpeechCue, type TimedWord } from './caption-engine.js';
import { chooseDepthWords } from './depth-words.js';
import { bare } from './styled-edit.js';
import { VERTICAL_FRAME, type FrameSize } from './frame.js';

/**
 * Word cards: a few strong phrases of the clip take the whole frame as they are said. CUT cuts to a flat colour with the
 * phrase set large; VEIL blurs and darkens the picture behind the phrase, whose words arrive as they are spoken. Only
 * words that were said, in the order they were said.
 */
export interface WordCard {
  /** The words before the key word, then the key word itself, then any that finish the clause. */
  words: { text: string; startSec: number; key: boolean }[];
  atSec: number;
  durationSec: number;
}

/** How long a card outlasts its last word, and the longest and shortest a card is on screen. */
const LINGER_SEC = 0.35;
const LONGEST_SEC = 3.2;
const SHORTEST_SEC = 0.7;
const WORDS_BEFORE = { CUT: 3, VEIL: 5 } as const;
/** A cut card hides the speaker, so its lead-in is short and it never opens the clip. */
const LEAD_SEC = { CUT: 0.9, VEIL: 2 } as const;
const OPENING_SEC = { CUT: 2.5, VEIL: 1.5 } as const;

const CLAUSE_END = /[,;:.!?\u0964\u0965\u2014]["')\]]?$/;
const tidy = (text: string) => text.replace(/[{}\\]/g, '').replace(/^[^\p{L}\p{N}$€£₹]+|[^\p{L}\p{N}\p{M}%]+$/gu, '');

/** The phrases worth a card, clear of `avoid`, in the order they are said. */
export function chooseWordCards(cues: readonly TimedSpeechCue[], durationSec: number, options: {
  look: WordCardsLook['look']; limit: number; keywords?: readonly string[];
  peak?: { startSec: number; endSec: number } | null; avoid?: readonly { startSec: number; endSec: number }[];
}): WordCard[] {
  const words = cues.flatMap((cue) => timedWords(cue).map((word, index, all): TimedWord & { last: boolean } => ({ ...word, last: index === all.length - 1 })));
  const ends = (index: number) => CLAUSE_END.test(words[index]!.text) || SENTENCE_END.test(words[index]!.text);
  const cards: WordCard[] = [];
  // More than asked for: a phrase that cannot be shown whole is passed over.
  for (const moment of chooseDepthWords(cues, durationSec, { ...options, limit: options.limit + 4 })) {
    if (cards.length >= options.limit) break;
    const at = words.findIndex((word) => Math.abs(word.startSec - moment.saidSec) < 0.001);
    if (at < 0) continue;
    let first = at;
    while (first > 0 && at - first < WORDS_BEFORE[options.look] && !ends(first - 1)
      && words[first]!.startSec - words[first - 1]!.endSec < 0.45
      && words[at]!.startSec - words[first - 1]!.startSec <= LEAD_SEC[options.look]) first -= 1;
    // A cut card leads in with a whole start of a phrase or with nothing: half a phrase in large type reads as a mistake.
    if (options.look === 'CUT' && first > 0 && !ends(first - 1) && words[first]!.startSec - words[first - 1]!.endSec < 0.45) first = at;
    // The rest of the clause when it is short; otherwise the phrase stops on its key word.
    let last = at;
    if (options.look === 'VEIL') {
      const finish = words.findIndex((_, index) => index >= at && ends(index));
      if (finish >= 0 && finish - at <= 2) last = finish;
    }
    // A card opens as its first word is said; a cut card on a single word opens on the word.
    const atSec = Math.max(0, words[first]!.startSec - 0.05);
    if (atSec < OPENING_SEC[options.look]) continue;
    const next = words[last + 1];
    const endSec = Math.min(durationSec - 0.3, words[last]!.endSec + LINGER_SEC, atSec + LONGEST_SEC,
      // Speech that runs on is not held up by the card.
      next ? Math.max(next.startSec + 0.12, words[at]!.startSec + 0.75) : Number.POSITIVE_INFINITY);
    if (endSec - atSec < SHORTEST_SEC || endSec < words[at]!.startSec + 0.3) continue;
    if ((options.avoid ?? []).some((range) => range.startSec < endSec && range.endSec > atSec)) continue;
    if (cards.some((card) => atSec < card.atSec + card.durationSec + 2.5 && endSec > card.atSec - 2.5)) continue;
    const said = words.slice(first, last + 1)
      .map((word, index) => ({ text: tidy(word.text), startSec: word.startSec, key: index === at - first }))
      .filter((word) => word.text && !/^(uh|um|erm)$/.test(bare(word.text)));
    if (said.some((word) => word.text.includes('*'))) continue;
    cards.push({ words: said, atSec: Number(atSec.toFixed(3)), durationSec: Number((endSec - atSec).toFixed(3)) });
  }
  return cards.sort((a, b) => a.atSec - b.atSec);
}

/** Average width of a letter against the type size libass is given, per face; measured generously so nothing is cut off. */
const LETTER: Record<string, number> = { Anton: 0.3, 'Instrument Serif': 0.36, Caveat: 0.34, 'Permanent Marker': 0.5, 'Noto Serif': 0.47, 'Noto Sans': 0.46 };

/** The largest type size at which `text` fits `width`, up to `most`. Scripts without a known width count as wide. */
export function fittedSize(text: string, font: string, width: number, most: number) {
  const latin = /^[\p{Script=Latin}\p{N}\p{P}\p{Sc}\p{Z}]+$/u.test(text);
  const share = latin ? LETTER[font] ?? 0.58 : 0.75;
  return Math.max(40, Math.min(most, Math.floor(width / (Math.max(1, [...text].length) * share))));
}

const tagColour = (hex: string) => `&H${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`.toUpperCase();
/** Ink that reads on `hex`: near-black on light colours, warm white on dark ones. */
export function inkOn(hex: string) {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
  return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? '#121214' : '#FBF7EE';
}

const SINGLE_WEIGHT = new Set(['Anton', 'Permanent Marker', 'Instrument Serif']);
const SERIF = new Set(['Instrument Serif', 'Noto Serif', 'DejaVu Serif']);

/** The cards as ASS dialogue lines on `style`, a bare style centred on its position. */
export function wordCardEvents(cards: readonly WordCard[], look: WordCardsLook, input: {
  highlightColor: string; style: string; time: (sec: number) => string;
}, frame: FrameSize = VERTICAL_FRAME): string[] {
  const midX = Math.round(frame.width / 2);
  const midY = Math.round(frame.height * 0.47);
  const width = frame.width - 150;
  const weight = SINGLE_WEIGHT.has(look.font) ? '\\b0' : '\\b1';
  const italic = SERIF.has(look.font) ? '\\i1' : '\\i0';
  const upper = (text: string) => (look.font === 'Anton' ? text.toLocaleUpperCase() : text);
  // Consecutive cards never share a colour: the highlight colour, ink, then paper.
  const colours = [input.highlightColor, '#121214', '#F6F1E6'];
  const sheet = `m 0 0 l ${frame.width} 0 ${frame.width} ${frame.height} 0 ${frame.height}`;
  return cards.flatMap((card, index) => {
    const from = input.time(card.atSec);
    const to = input.time(card.atSec + card.durationSec);
    const line = (layer: number, body: string) => `Dialogue: ${layer},${from},${to},${input.style},,0,0,0,,${body}`;
    const key = card.words.findIndex((word) => word.key);
    const keyText = upper(card.words[key]?.text ?? '');
    const before = card.words.slice(0, key);
    const after = card.words.slice(key + 1);
    /** A word that arrives as it is said. */
    const arrives = (word: WordCard['words'][number], ms = 110) => {
      const start = Math.max(0, Math.round((word.startSec - card.atSec) * 1000) - 40);
      return `\\alpha&HFF&\\t(${start},${start + ms},\\alpha&H00&)`;
    };
    const small = (words: WordCard['words'], colour: string, size: number) =>
      words.map((word) => `{${arrives(word)}\\c${tagColour(colour)}\\fs${size}}${word.text}`).join(' ');
    const keySize = fittedSize(keyText, look.font, width, look.look === 'CUT' ? 560 : 340);
    const beforeText = before.map((word) => word.text).join(' ');
    const afterText = after.map((word) => word.text).join(' ');
    if (look.look === 'CUT') {
      const colour = colours[index % colours.length]!;
      const ink = inkOn(colour);
      const hit = Math.max(0, Math.round((card.words[key]!.startSec - card.atSec) * 1000) - 40);
      const leadSize = beforeText ? fittedSize(beforeText, 'Noto Serif', width, 118) : 0;
      return [
        // The sheet closes over the picture from the bottom in about three frames.
        line(4, `{\\an7\\pos(0,0)\\c${tagColour(colour)}\\clip(0,${Math.round(frame.height * 0.55)},${frame.width},${frame.height})` +
          `\\t(0,90,\\clip(0,0,${frame.width},${frame.height}))\\p1}${sheet}{\\p0}`),
        ...(beforeText ? [line(5, `{\\an2\\q2\\pos(${midX},${midY - Math.round(keySize * 0.36)})\\fnNoto Serif\\b0\\i1}${small(before, ink, leadSize)}`)] : []),
        line(5, `{\\an5\\q2\\pos(${midX},${midY})\\fn${look.font}${weight}\\i0\\fs${keySize}\\c${tagColour(ink)}` +
          `\\alpha&HFF&\\fscx128\\fscy128\\blur6\\t(${hit},${hit + 1},\\alpha&H00&)\\t(${hit},${hit + 130},\\fscx100\\fscy100\\blur0)}${keyText}`),
      ];
    }
    const lead = beforeText ? fittedSize(beforeText, look.font, width, 118) : 0;
    const tail = afterText ? fittedSize(afterText, look.font, width, 118) : 0;
    return [
      line(4, `{\\an7\\pos(0,0)\\c&H0C0A0A&\\alpha&H58&\\fad(160,160)\\p1}${sheet}{\\p0}`),
      ...(beforeText ? [line(5, `{\\an2\\q2\\pos(${midX},${midY - Math.round(keySize * 0.34)})\\fad(0,140)\\fn${look.font}${weight}\\i0}${small(before, '#FBF7EE', lead)}`)] : []),
      line(5, `{\\an5\\q2\\pos(${midX},${midY})\\fad(0,140)\\fn${look.font}${weight}${italic}\\fs${keySize}\\c${tagColour(input.highlightColor)}${arrives(card.words[key]!, 180)}}${keyText}`),
      ...(afterText ? [line(5, `{\\an8\\q2\\pos(${midX},${midY + Math.round(keySize * 0.34)})\\fad(0,140)\\fn${look.font}${weight}\\i0}${small(after, '#FBF7EE', tail)}`)] : []),
    ];
  });
}

/** Blurs the picture behind each VEIL card; null for cut cards, which cover it. Runs before any zoom, where `t` is the clip's time. */
export function wordCardBlurFilter(cards: readonly WordCard[], look: WordCardsLook | undefined): string | null {
  if (look?.look !== 'VEIL' || !cards.length) return null;
  const during = cards.map((card) => `between(t,${(card.atSec + 0.06).toFixed(3)},${(card.atSec + card.durationSec - 0.06).toFixed(3)})`).join('+');
  return `boxblur=luma_radius=22:luma_power=2:enable='${during}'`;
}

const seconds = (value: string) => {
  const [h, m, s] = value.split(':').map(Number) as [number, number, number];
  return h * 3600 + m * 60 + s;
};

/**
 * The captions with nothing drawn while a card has the frame: a caption event under a card is cut short or starts after
 * it. The captions file kept with the clip stays whole; only the one drawn into the picture changes.
 */
export function hideCaptionsDuring(ass: string, cards: readonly Pick<WordCard, 'atSec' | 'durationSec'>[], time: (sec: number) => string): string {
  if (!cards.length) return ass;
  return ass.split('\n').flatMap((line) => {
    const match = /^(Dialogue: *[^,]*,)([^,]*),([^,]*)(,.*)$/s.exec(line);
    if (!match) return [line];
    let ranges = [{ from: seconds(match[2]!), to: seconds(match[3]!) }];
    for (const card of cards) {
      const until = card.atSec + card.durationSec;
      ranges = ranges.flatMap(({ from, to }) => (until <= from || card.atSec >= to ? [{ from, to }] : [{ from, to: card.atSec }, { from: until, to }]));
    }
    // A word fill would start over after the card, so only its part before the card stays.
    if (/\\k/.test(match[4]!)) ranges = ranges.slice(0, 1).filter(({ from }) => from === seconds(match[2]!));
    return ranges.filter(({ from, to }) => to - from >= 0.06).map(({ from, to }) => `${match[1]}${time(from)},${time(to)}${match[4]}`);
  }).join('\n');
}
