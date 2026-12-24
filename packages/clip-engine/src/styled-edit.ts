import { PORTUGUESE_STOP_WORDS, type AudioLook, type CaptionLook, type ColorLook, type MotionLook } from '@clip-network/shared';
import { LUT_FILE_NAME } from './luts.js';
import { atHeight, BOTTOM_CAPTION_MARGIN_V, VERTICAL_FRAME, type FrameSize } from './frame.js';
import { containsDevanagari, DEVANAGARI_CAPTION_FONT, SENTENCE_END, timedWords, type TimedSpeechCue } from './caption-engine.js';

/**
 * The editing-style renderer: captions in a chosen look and animation, and the FFmpeg filters for
 * sound, colour and zoom punch-ins. Clips without a style keep `buildWordSyncedAss` and the plain mix.
 */

/**
 * Caption fonts with a single weight (deploy/caption-fonts). libass would thicken them artificially for bold, which
 * smears their shapes, so they are always set at their own weight.
 */
export const SINGLE_WEIGHT_CAPTION_FONTS: ReadonlySet<string> = new Set(['Anton', 'Permanent Marker', 'Instrument Serif']);

/** '#RRGGBB' plus opacity (0-100) as an ASS colour, which is &HAABBGGRR with 00 meaning opaque. */
export function assColour(hex: string, opacityPct = 100) {
  const value = hex.replace('#', '');
  const alpha = Math.round((1 - Math.min(100, Math.max(0, opacityPct)) / 100) * 255);
  return `&H${alpha.toString(16).padStart(2, '0')}${value.slice(4, 6)}${value.slice(2, 4)}${value.slice(0, 2)}`.toUpperCase();
}

/** Override-tag colour (no alpha byte): &HBBGGRR&. */
function tagColour(hex: string) {
  const value = hex.replace('#', '');
  return `&H${value.slice(4, 6)}${value.slice(2, 4)}${value.slice(0, 2)}&`.toUpperCase();
}

function fmtTime(sec: number) {
  const total = Math.round(Math.max(0, sec) * 100);
  const h = Math.floor(total / 360000);
  const m = Math.floor((total % 360000) / 6000);
  const s = Math.floor((total % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(total % 100).padStart(2, '0')}`;
}

export const STOP_WORDS = new Set(('the a an and or but so to of in on at for with from by is are was were be been it its this that these those ' +
  'i you he she we they me him her us them my your our their what which who when where why how not no yes just really very ' +
  'about into over then than there here have has had do does did can could would should will shall may might must going ' +
  'gonna like yeah okay well also because some any all more most other such only own same too everything something anything ' +
  // Contractions carry no meaning of their own, so they never take the star or a highlight.
  "don't won't can't isn't aren't wasn't weren't didn't doesn't couldn't wouldn't shouldn't it's i'm i've i'll i'd you're you've " +
  "we're we've they're they've he's she's that's there's what's let's").split(' ').concat([...PORTUGUESE_STOP_WORDS]));

/**
 * Symbols after certain words. Only glyphs the caption fonts draw: the subtitle renderer cannot show
 * colour emoji, so these are the black-and-white symbols DejaVu has.
 */
const SYMBOLS: readonly [RegExp, string][] = [
  [/^(fire|hot|lit|insane|crazy|amazing|incredible)$/, '★'], [/^(money|cash|dollars?|rich|paid|price)$/, '$'],
  [/^(love|loved|heart)$/, '♥'], [/^(win|won|winner|victory|champion)$/, '★'],
  [/^(fast|quick|speed|power|energy|electric)$/, '⚡'], [/^(sun|sunny|summer|morning)$/, '☀'],
  [/^(music|song|sing|beat)$/, '♪'], [/^(happy|funny|laugh|lol|haha)$/, '☺'], [/^(yes|correct|right|done|exactly)$/, '✔'],
  [/^(warning|careful|danger|dangerous)$/, '⚠'], [/^(flight|plane|fly|travel)$/, '✈'],
  // Portuguese.
  [/^(fogo|incrível|insano|louco|loucura)$/, '★'], [/^(dinheiro|grana|rico|reais|preço|pago)$/, '$'],
  [/^(amor|amo|coração)$/, '♥'], [/^(ganhar|ganhei|ganhou|venceu|vitória|campeão)$/, '★'],
  [/^(rápido|velocidade|energia)$/, '⚡'], [/^(sol|verão)$/, '☀'], [/^(música|canção|cantar)$/, '♪'],
  [/^(engraçado|rindo|kkk+|rsrs+)$/, '☺'], [/^(exatamente|correto|pronto)$/, '✔'],
  [/^(cuidado|perigo|perigoso)$/, '⚠'], [/^(avião|voo|viagem|viajar)$/, '✈'],
];

/** True for small common words ("the", "from", "and") that should not end a headline. */
export function isStopWord(word: string) {
  return STOP_WORDS.has(bare(word));
}

export function bare(word: string) {
  return word.toLowerCase().replace(/\u2019/g, "'").replace(/[^\p{L}\p{N}']/gu, '');
}

/**
 * The one word of a caption page (or a headline) that carries it: a number first, then a named topic, then the
 * longest word that is not filler. -1 when every word is filler.
 */
export function starIndex(words: readonly string[], keywords: readonly string[] = []) {
  let best = -1;
  let bestScore = 0;
  words.forEach((word, index) => {
    const plain = bare(word);
    if (!plain || STOP_WORDS.has(plain)) return;
    const named = keywords.some((keyword) => keyword.toLowerCase().split(/\s+/).includes(plain));
    const score = (/\d/.test(plain) ? 100 : 0) + (named ? 50 : 0) + Math.min(plain.length, 12);
    if (plain.length < 3 && !/\d/.test(plain)) return;
    if (score > bestScore) { best = index; bestScore = score; }
  });
  return best;
}

/** Words worth highlighting: numbers, named topics, and long words that are not filler. */
export function isKeyword(word: string, keywords: readonly string[] = []) {
  const plain = bare(word);
  if (!plain) return false;
  if (/\d/.test(plain)) return true;
  if (keywords.some((keyword) => keyword.toLowerCase().split(/\s+/).includes(plain))) return true;
  return plain.length >= 7 && !STOP_WORDS.has(plain);
}

export function symbolFor(word: string) {
  const plain = bare(word);
  return SYMBOLS.find(([pattern]) => pattern.test(plain))?.[1] ?? null;
}

const POSITION = {
  BOTTOM: { alignment: 2, marginV: BOTTOM_CAPTION_MARGIN_V },
  // Chest height: the exact middle of a close-up is the speaker's mouth.
  MIDDLE: { alignment: 2, marginV: 740 },
  TOP: { alignment: 8, marginV: 220 },
} as const;

/**
 * Captions in a style's look. Words are grouped into pages of `wordsPerLine * lines`; each animation is
 * built from ASS override tags (\kf fills, \t transforms, \alpha reveals) so libass renders it directly.
 */
/**
 * Colour emoji (Twemoji code points, bundled in the worker image as PNGs) for words worth one. Drawn as
 * stickers over the picture, because the subtitle renderer cannot draw colour emoji.
 */
const EMOJI: readonly [RegExp, string][] = [
  [/^(fire|hot|lit)$/, '1f525'], [/^(money|cash|dollars?|rich|paid|price|million|millions)$/, '1f4b0'],
  [/^(love|loved|heart)$/, '2764'], [/^(win|won|winner|victory|champion|champions)$/, '1f3c6'],
  [/^(fast|quick|speed|power|energy|electric)$/, '26a1'], [/^(sun|sunny|summer)$/, '2600'],
  [/^(funny|laugh|laughing|lol|haha|hahaha|lmao|hilarious)$/, '1f602'], [/^(scared|scary|terrified|shocked|shock|omg)$/, '1f631'],
  [/^(insane|crazy|unbelievable|mindblowing|wild)$/, '1f92f'], [/^(dead|dying|died)$/, '1f480'],
  [/^(look|watch|see|seen)$/, '1f440'], [/^(perfect|hundred|100)$/, '1f4af'], [/^(rocket|launch|launched|moon)$/, '1f680'],
  [/^(party|celebrate|celebration|congrats|congratulations|birthday)$/, '1f389'], [/^(think|thinking|wonder|hmm)$/, '1f914'],
  [/^(yes|correct|done|exactly)$/, '2705'],
  // Portuguese.
  [/^(fogo)$/, '1f525'], [/^(dinheiro|grana|rico|reais|preço|milhão|milhões)$/, '1f4b0'], [/^(amor|amo|coração)$/, '2764'],
  [/^(ganhar|ganhei|ganhou|venceu|vitória|campeão|campeões)$/, '1f3c6'], [/^(rápido|velocidade|energia)$/, '26a1'],
  [/^(sol|verão)$/, '2600'], [/^(engraçado|rindo|kkk+|rsrs+)$/, '1f602'], [/^(medo|assustado|chocado|chocante)$/, '1f631'],
  [/^(insano|louco|loucura|inacreditável|absurdo)$/, '1f92f'], [/^(morto|morri|morrendo)$/, '1f480'],
  [/^(olha|olhem|veja|vejam)$/, '1f440'], [/^(perfeito|perfeita|cem)$/, '1f4af'], [/^(foguete|lançamento|lançou|lua)$/, '1f680'],
  [/^(festa|comemorar|parabéns|aniversário)$/, '1f389'], [/^(pensando|pensa|imagina)$/, '1f914'], [/^(exatamente|correto|pronto)$/, '2705'],
];

/** Every emoji code point a sticker can use: the files bundled in the worker image. */
export const STICKER_CODES: readonly string[] = [...new Set(EMOJI.map(([, code]) => code))];

/** The emoji code point for a word, when it has one. */
export function emojiFor(word: string) {
  const plain = bare(word);
  return EMOJI.find(([pattern]) => pattern.test(plain))?.[1] ?? null;
}

export interface Sticker { code: string; atSec: number; durationSec: number }

/**
 * Where colour emoji pop up: on words that have one, as the word is said, for 1.2 seconds, at least 2.5
 * seconds apart, at most four per clip, never past the end.
 */
export function chooseStickers(cues: readonly TimedSpeechCue[], durationSec: number): Sticker[] {
  const stickers: Sticker[] = [];
  for (const cue of cues) {
    for (const word of timedWords(cue)) {
      const code = emojiFor(word.text);
      if (!code || stickers.length >= 4 || word.startSec >= durationSec - 0.3) continue;
      if (stickers.some((s) => Math.abs(s.atSec - word.startSec) < 2.5)) continue;
      stickers.push({ code, atSec: Math.round(word.startSec * 100) / 100, durationSec: Math.round(Math.min(1.2, durationSec - word.startSec) * 100) / 100 });
    }
  }
  return stickers;
}

export function buildStyledAss(cues: readonly TimedSpeechCue[], look: CaptionLook,
  options: { keywords?: readonly string[]; /** Colour emoji are drawn as stickers: leave the plain symbols out. */ stickers?: boolean } = {},
  frame: FrameSize = VERTICAL_FRAME) {
  const position = { ...POSITION[look.position], marginV: atHeight(POSITION[look.position].marginV, frame) };
  const box = look.background;
  // On a box, or an outline wide enough to be one, only the letters of the coming words are dimmed.
  const solid = box || look.outlinePx >= 12;
  // BorderStyle 3 draws an opaque box in the outline colour; the outline width becomes the box padding.
  const outlineColour = box ? assColour(look.backgroundColor, look.backgroundOpacity) : assColour(look.outlineColor);
  const outline = box ? Math.max(8, Math.round(look.sizePx / 5)) : look.outlinePx;
  const primary = look.animation === 'KARAOKE' ? assColour(look.highlightColor) : assColour(look.textColor);
  const secondary = assColour(look.textColor);
  const styleLine = (name: string, font: string) => `Style: ${[
    name, font, look.sizePx, primary, secondary, outlineColour, assColour('#000000', 60), look.bold && !SINGLE_WEIGHT_CAPTION_FONTS.has(font) ? -1 : 0, 0, 0, 0,
    100, 100, 0, 0, box ? 3 : 1, outline, box ? 0 : look.shadowPx, position.alignment, 64, 64, position.marginV, 1,
  ].join(',')}`;
  const lines = [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${frame.width}`, `PlayResY: ${frame.height}`, 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    styleLine('ClipCaption', look.font),
    styleLine('ClipCaptionDeva', DEVANAGARI_CAPTION_FONT),
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  if (!look.enabled) return `${lines.join('\n')}\n`;

  const highlight = tagColour(look.highlightColor);
  const text = tagColour(look.textColor);
  const accent = look.accent ?? null;
  // A glow is the word's outline in the highlight colour, part see-through and blurred wide, so the word itself
  // stays readable inside its halo; a box already frames the words.
  const glow = accent?.glow && !box
    ? `\\3c${highlight}\\3a&H70&\\bord${Math.max(3, Math.round(look.sizePx / 14))}\\blur${Math.max(8, Math.round(look.sizePx / 5))}` : '';
  const glowReset = glow ? `\\3c${tagColour(look.outlineColor)}\\3a&H00&\\bord${outline}\\blur0` : '';
  // A single-weight accent font drops bold while it is on, and plain bold words get it back after.
  const unbold = accent && look.bold && SINGLE_WEIGHT_CAPTION_FONTS.has(accent.font) && !SINGLE_WEIGHT_CAPTION_FONTS.has(look.font);
  // HIGHLIGHT gives each phrase the next accent colour, so consecutive captions never look the same.
  const accents = highlightAccents(look.highlightColor, look.phraseColors).map(tagColour);
  let phrase = 0;
  for (const cue of cues) {
    if (cue.endSec <= cue.startSec || !cue.text.trim()) continue;
    const devanagari = containsDevanagari(cue.text);
    const style = devanagari ? 'ClipCaptionDeva' : 'ClipCaption';
    const baseFont = devanagari ? DEVANAGARI_CAPTION_FONT : look.font;
    const words = timedWords(cue).map((word) => ({
      ...word,
      key: look.keywordHighlight && isKeyword(word.text, options.keywords),
      symbol: look.emoji && !options.stickers ? symbolFor(word.text) : null,
      text: (look.uppercase && !devanagari ? word.text.toUpperCase() : word.text).replace(/[{}\\]/g, ''),
    }));
    // With a star word (or an accent), only the strongest word of each page is a key word, and it is set apart.
    const starred = <T extends { text: string; key: boolean }>(page: T[]): (T & { star: boolean })[] => {
      if (!look.starWord && !accent) return page.map((word) => ({ ...word, star: false }));
      const at = starIndex(page.map((word) => word.text), options.keywords);
      return page.map((word, index) => ({ ...word, key: index === at, star: index === at }));
    };
    /**
     * The size a word rests at, in percent: an accented star word at the accent's size, else 100. A plain star word
     * keeps its older treatment, set where it applies (larger in NONE, SCALE and BOUNCE; the key-word size in KARAOKE).
     */
    const restPct = (word: { star: boolean }) => (word.star && accent ? accent.scalePct : 100);
    /** Override tags that switch a star word into its accent and back; the size is left to the caller. */
    // No glow on a word not said yet: the halo's own alpha would show it before the word itself.
    const accentOn = (word: { star: boolean }, hidden = false) =>
      word.star && accent ? `${devanagari ? '' : `\\fn${accent.font}${unbold ? '\\b0' : ''}`}${accent.italic ? '\\i1' : ''}${hidden ? '' : glow}` : '';
    const accentOff = (word: { star: boolean }) =>
      word.star && accent ? `\\fn${baseFont}${unbold && !devanagari ? '\\b1' : ''}${accent.italic ? '\\i0' : ''}${glowReset}` : '';
    const size = (pct: number) => `\\fscx${pct}\\fscy${pct}`;
    const sized = (pct: number) => (pct === 100 ? '' : size(pct));
    /**
     * A word with its override tags: `pre` (alpha, colour), the accent, then `sizing`. Tags close after the word only
     * when it changed the size or font, so captions without an accent come out exactly as before.
     */
    const wrap = (word: { text: string; symbol: string | null; star: boolean }, pre: string, sizing: string, hidden = false) => {
      const head = pre + accentOn(word, hidden) + sizing;
      return `${head ? `{${head}}` : ''}${label(word)}${sizing || (word.star && accent) ? `{${accentOff(word)}${size(100)}}` : ''}`;
    };
    const label = (word: { text: string; symbol: string | null; star: boolean }) =>
      (word.star && accent?.uppercase && !devanagari ? word.text.toUpperCase() : word.text) + (word.symbol ? ` ${word.symbol}` : '');
    // Words wrap every `wordsPerLine`; an accent on its own line also breaks the line before and after it.
    const separatorFor = (page: readonly { star: boolean }[]) => (index: number) => {
      if (index === 0) return '';
      if (accent?.ownLine && (page[index]!.star || page[index - 1]!.star)) return '\\N';
      return index % look.wordsPerLine === 0 ? '\\N' : ' ';
    };
    if (look.animation === 'HIGHLIGHT') {
      for (const page of phrasePages(words, look.wordsPerLine * look.lines).map(starred)) {
        const accentColour = accents[phrase % accents.length]!;
        // Every other phrase without a key word is drawn wholly in its accent; the rest are white with the key words in it.
        const whole = phrase % 2 === 1 && !page.some((word) => word.key);
        phrase += 1;
        const pageStart = page[0]!.startSec;
        const pageEnd = Math.max(pageStart + 0.1, page.at(-1)!.endSec);
        const separator = separatorFor(page);
        page.forEach((current, at) => {
          const start = at === 0 ? pageStart : current.startSec;
          const end = at === page.length - 1 ? pageEnd : Math.max(start + 0.04, page[at + 1]!.startSec);
          const body = page.map((word, index) => {
            // Words not said yet take their space but stay hidden, so the line never shifts as it fills.
            const rest = restPct(word);
            if (index > at) return `${separator(index)}${wrap(word, '\\alpha&HFF&', sized(rest), true)}`;
            const colour = whole || word.key ? accentColour : text;
            const pop = index === at ? `${size(Math.round(rest * 1.22))}\\t(0,110,${size(rest)})` : sized(rest);
            return `${separator(index)}${wrap(word, `\\alpha&H00&\\c${colour}`, pop)}`;
          }).join('');
          lines.push(`Dialogue: 0,${fmtTime(start)},${fmtTime(end)},${style},,0,0,0,,${body}`);
        });
      }
      continue;
    }
    const pageSize = look.wordsPerLine * look.lines;
    for (let offset = 0; offset < words.length; offset += pageSize) {
      const page = starred(words.slice(offset, offset + pageSize));
      const pageStart = page[0]!.startSec;
      const pageEnd = Math.max(pageStart + 0.1, page.at(-1)!.endSec);
      const separator = separatorFor(page);
      const dialogue = (start: number, end: number, body: string) =>
        lines.push(`Dialogue: 0,${fmtTime(start)},${fmtTime(end)},${style},,0,0,0,,${body}`);
      /** A word in its resting look: accent font and size when it is the star, back to plain after. */
      const dressed = (word: (typeof page)[number], tags: string, pct = restPct(word), hidden = false) => wrap(word, tags, sized(pct), hidden);

      if (look.animation === 'KARAOKE') {
        let cursorCs = Math.round(pageStart * 100);
        const body = page.map((word, index) => {
          const startCs = Math.max(cursorCs, Math.round(word.startSec * 100));
          const endCs = Math.max(startCs + 4, Math.round(word.endSec * 100));
          const pause = startCs > cursorCs ? `{\\k${startCs - cursorCs}}` : '';
          cursorCs = endCs;
          // A keyword fills in like the rest but stays a little larger.
          return `${separator(index)}${pause}{\\kf${endCs - startCs}}${dressed(word, '', word.star && accent ? restPct(word) : word.key ? 112 : 100)}`;
        }).join('');
        dialogue(pageStart, pageEnd, body);
        continue;
      }
      if (look.animation === 'NONE' || look.animation === 'SCALE' || look.animation === 'BOUNCE') {
        const entrance = look.animation === 'SCALE'
          ? '{\\fscx70\\fscy70\\t(0,140,\\fscx100\\fscy100)}'
          : look.animation === 'BOUNCE' ? '{\\fscx80\\fscy80\\t(0,90,\\fscx112\\fscy112)\\t(90,200,\\fscx100\\fscy100)}' : '';
        const body = page.map((word, index) =>
          `${separator(index)}${dressed(word, `\\c${word.key ? highlight : text}`, word.star && !accent ? 118 : restPct(word))}`).join('');
        dialogue(pageStart, pageEnd, entrance + body);
        continue;
      }
      // POP, WORD_BY_WORD and REVEAL: one event per spoken word, so the current word can change.
      page.forEach((current, at) => {
        const start = at === 0 ? pageStart : current.startSec;
        const end = at === page.length - 1 ? pageEnd : Math.max(start + 0.04, page[at + 1]!.startSec);
        const body = page.map((word, index) => {
          const rest = restPct(word);
          if (look.animation === 'WORD_BY_WORD' && index > at) return `${separator(index)}${dressed(word, '\\alpha&HFF&', rest, true)}`;
          // REVEAL: words still to come are drawn at about a third of their strength, so the line reads ahead.
          if (look.animation === 'REVEAL' && index > at) return `${separator(index)}${dressed(word, `${solid ? '\\1a' : '\\alpha'}&HA8&\\c${text}`, rest, true)}`;
          const colour = look.animation === 'REVEAL' ? (word.key ? highlight : text) : index === at || word.key ? highlight : text;
          const pop = look.animation === 'POP' && index === at ? `${size(Math.round(rest * 1.25))}\\t(0,120,${size(rest)})` : sized(rest);
          return `${separator(index)}${wrap(word, `\\alpha&H00&\\c${colour}`, pop)}`;
        }).join('');
        dialogue(start, end, body);
      });
    }
  }
  return `${withoutOverlaps(lines).join('\n')}\n`;
}

/** Words timed on top of each other would put two captions on screen at once, one pushed above the other: the earlier one ends. */
function withoutOverlaps(lines: readonly string[]) {
  const timing = /^(Dialogue: 0,)([^,]+),([^,]+)(,.*)$/s;
  return lines.flatMap((line, index) => {
    const own = timing.exec(line);
    const next = own && timing.exec(lines[index + 1] ?? '');
    // Times are written alike (h:mm:ss.cc), so they compare as text.
    if (!own || !next || own[3]! <= next[2]!) return [line];
    return own[2]! < next[2]! ? [`${own[1]}${own[2]},${next[2]}${own[4]}`] : [];
  });
}

/** The accent colours HIGHLIGHT captions rotate through: the style's own highlight first, then its phrase colours or fixed bright ones. */
export function highlightAccents(first: string, others: readonly string[] = ['#FF3B5C', '#2EE6FF', '#FF4FD8', '#7CFF4F', '#FFE600']) {
  return [...new Set([first, ...others].map((c) => c.toUpperCase()))];
}

/**
 * Words grouped into short caption pages that follow the speech: a page ends at a clause or sentence end, before
 * a pause of 0.45 s or more, or when it holds `max` words.
 */
export function phrasePages<T extends { text: string; startSec: number; endSec: number }>(words: readonly T[], max: number): T[][] {
  const pages: T[][] = [];
  let page: T[] = [];
  words.forEach((word, index) => {
    page.push(word);
    const next = words[index + 1];
    if (page.length >= max || !next || /[.!?,;:\u0964\u0965]["')\]]?$/.test(word.text) || next.startSec - word.endSec >= 0.45) {
      pages.push(page);
      page = [];
    }
  });
  return pages;
}

const scale = (neutral: number, target: number, intensity: number) =>
  Number((neutral + (target - neutral) * (intensity / 100)).toFixed(3));

/**
 * FFmpeg video filters for a colour look and its grade, or null for none. Applied before captions are
 * drawn. The grade reads `LUT_FILE_NAME` from the render folder (FFmpeg runs there); the renderer writes it
 * with `buildLutCube` whenever `color.lut` is set.
 */
export function colorFilter(color: ColorLook): string | null {
  const look = profileFilter(color);
  const grade = color.lut && (color.lutStrength ?? 100) > 0 ? `lut3d=file=${LUT_FILE_NAME}:interp=tetrahedral` : null;
  return [look, grade].filter(Boolean).join(',') || null;
}

function profileFilter(color: ColorLook): string | null {
  const k = color.intensity;
  if (color.profile === 'NONE' || k === 0) return null;
  switch (color.profile) {
    case 'NATURAL':
      // Stretch the levels toward full range (automatic exposure), then a little contrast and colour.
      return `normalize=blackpt=black:whitept=white:smoothing=30:independence=0:strength=${scale(0, 0.6, k)},` +
        `eq=contrast=${scale(1, 1.08, k)}:saturation=${scale(1, 1.12, k)}`;
    case 'VIVID':
      return `eq=contrast=${scale(1, 1.15, k)}:saturation=${scale(1, 1.5, k)}:brightness=${scale(0, 0.02, k)}`;
    case 'WARM':
      return `colorbalance=rs=${scale(0, 0.1, k)}:bs=${scale(0, -0.1, k)}:rm=${scale(0, 0.08, k)}:bm=${scale(0, -0.08, k)},` +
        `eq=saturation=${scale(1, 1.1, k)}`;
    case 'COOL':
      return `colorbalance=rs=${scale(0, -0.08, k)}:bs=${scale(0, 0.1, k)}:rm=${scale(0, -0.05, k)}:bm=${scale(0, 0.08, k)}`;
    case 'MONO':
      return `hue=s=${scale(1, 0, k)},eq=contrast=${scale(1, 1.12, k)}`;
    case 'FILM':
      return `eq=contrast=${scale(1, 1.1, k)}:saturation=${scale(1, 0.85, k)}:gamma=${scale(1, 0.95, k)},` +
        `colorbalance=rs=${scale(0, 0.04, k)}:bs=${scale(0, -0.05, k)}:rh=${scale(0, 0.05, k)}:bh=${scale(0, -0.04, k)},` +
        `vignette=angle=${scale(0, 0.45, k)}`;
    default:
      return null;
  }
}

/**
 * FFmpeg audio filters for the dialogue track, or null for none. They run before sound effects are mixed
 * in and before loudness normalisation, so speech stays on top.
 */
export function voiceFilter(audio: AudioLook): string | null {
  const parts = [
    audio.denoise ? 'afftdn=nr=12:nf=-30:tn=1' : null,
    audio.voiceEq ? 'highpass=f=80,equalizer=f=250:t=q:w=1:g=-2,equalizer=f=3200:t=q:w=1.2:g=3' : null,
    audio.compress ? 'acompressor=threshold=0.125:ratio=3:attack=10:release=200:makeup=2' : null,
  ].filter(Boolean);
  return parts.length ? parts.join(',') : null;
}

export interface PunchIn { startSec: number; endSec: number }

/**
 * Where to zoom in: at the start of emphatic sentences (exclamations, questions, numbers, key words), at
 * least four seconds apart, never in the first second or the last 1.5 seconds, at most `motion.punchIns`.
 */
export function choosePunchIns(cues: readonly TimedSpeechCue[], durationSec: number, motion: MotionLook, keywords: readonly string[] = [],
  peak: { startSec: number; endSec: number } | null = null): PunchIn[] {
  if (motion.punchIns === 0) return [];
  const candidates = cues
    .filter((cue) => cue.startSec >= 1 && cue.startSec < durationSec - 1.5)
    .map((cue) => {
      const trimmed = cue.text.trim();
      const score = (/[!?]["')\]]?$/.test(trimmed) ? 3 : 0) + (SENTENCE_END.test(trimmed) ? 1 : 0) +
        trimmed.split(/\s+/).filter((word) => isKeyword(word, keywords)).length +
        // The story's peak (planStoryBeats) is the moment worth the zoom.
        (peak && cue.startSec >= peak.startSec - 0.05 && cue.startSec < peak.endSec ? 3 : 0);
      return { cue, score };
    })
    .sort((a, b) => b.score - a.score || a.cue.startSec - b.cue.startSec);
  const chosen: PunchIn[] = [];
  for (const { cue } of candidates) {
    if (chosen.length >= motion.punchIns) break;
    if (chosen.some((punch) => Math.abs(punch.startSec - cue.startSec) < 4)) continue;
    const endSec = Math.min(cue.endSec, cue.startSec + 2.5, durationSec - 0.5);
    if (endSec - cue.startSec < 0.8) continue;
    chosen.push({ startSec: Number(cue.startSec.toFixed(2)), endSec: Number(endSec.toFixed(2)) });
  }
  return chosen.sort((a, b) => a.startSec - b.startSec);
}

/** A centred zoom during the punch-in windows on a 30 fps picture the size of `frame`. */
/** How long the picture shakes after an impact, in seconds. */
export const IMPACT_SHAKE_SEC = 0.32;

/**
 * A short camera shake on each impact (the boom on a punchline or a hook), easing out over IMPACT_SHAKE_SEC, as an
 * editor adds by hand. The picture is cut 1.5% smaller on each side and scaled back so the shake never shows an edge;
 * that slight constant zoom is not visible. Runs before the captions, which stay still.
 */
export function impactShakeFilter(hits: readonly number[], frame: FrameSize = VERTICAL_FRAME): string | null {
  const times = hits.filter((t) => Number.isFinite(t) && t >= 0);
  if (!times.length) return null;
  const pad = Math.max(4, Math.round((frame.width * 0.03) / 2) * 2);
  const half = pad / 2;
  const amplitude = half - 1;
  const envelope = times.map((at) => `between(t,${at.toFixed(3)},${(at + IMPACT_SHAKE_SEC).toFixed(3)})*(1-(t-${at.toFixed(3)})/${IMPACT_SHAKE_SEC})`).join('+');
  return `crop=w=iw-${pad}:h=ih-${pad}:x='${half}+${amplitude}*(${envelope})*sin(t*71)':y='${half}+${amplitude}*(${envelope})*cos(t*57)',` +
    `scale=${frame.width}:${frame.height},setsar=1`;
}

export function punchInFilter(punchIns: readonly PunchIn[], zoomPct: number, frame: FrameSize = VERTICAL_FRAME): string | null {
  if (!punchIns.length) return null;
  const zoom = (zoomPct / 100).toFixed(3);
  const active = punchIns.map((punch) => `between(it,${punch.startSec},${punch.endSec})`).join('+');
  return `zoompan=z='if(${active},${zoom},1)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${frame.width}x${frame.height}:fps=30`;
}
