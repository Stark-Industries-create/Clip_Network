import { SENTENCE_END, timedWords, type TimedSpeechCue } from './caption-engine.js';
import { STOP_WORDS, bare } from './styled-edit.js';

/** A spoken word that may stand behind the person, and the stretch of the finished clip it would be on screen for. */
export interface DepthWord {
  /** In capitals. */
  word: string;
  /** As the transcript writes it. */
  spoken: string;
  saidSec: number; atSec: number; durationSec: number;
}

/** How long a word stands there, and the shortest stretch it can still be read in. */
const HOLD_SEC = 2;
const SHORTEST_SEC = 1.1;
/** It starts to rise just before it is said, so it is up on the word. */
const LEAD_SEC = 0.12;
const GAP_SEC = 4.5;
const FPS = 30;

/** Words that pass as content but say little on their own, so they only stand there when the creator named them as a topic. */
const WEAK_WORDS = new Set(('good great nice thing things stuff people person kind sort part lots want wants need needs think thinks thought know knows knew ' +
  'said says tell told talk talking come comes came coming make makes made making take takes took give gives gave get gets getting goes went gone ' +
  'look looks looking feel feels put puts first last past next back down around through after before while again still even much many maybe actually ' +
  'basically literally probably definitely different whole little another someone somebody anyone everyone everybody guys right mean means time times ' +
  'happen happens happened super hugely left take takes took taken being doing having called keep keeps kept find found start started trying tried work works used using were weren').split(' '));

/** What stands on the wall: the word as said, without the punctuation around it. */
function wallText(word: string) {
  return word.replace(/\u2019/g, "'").replace(/^[^\p{L}\p{N}$€£₹]+|[^\p{L}\p{N}%]+$/gu, '').replace(/'s$/i, '');
}

/**
 * The words worth standing in the room, best first, at least GAP_SEC apart: numbers, named topics and strong words on the
 * peak, at the opening and at the end of a sentence. Only words that were said, as they were said. `cuts` are the times the
 * picture jumps (joins, zooms, speaker changes): a word never stands across one. `avoid` are times something else is on
 * screen; with `within`, a word only stands inside one of those ranges (the close-ups of a letterboxed clip).
 */
export function chooseDepthWords(cues: readonly TimedSpeechCue[], durationSec: number, options: {
  keywords?: readonly string[];
  peak?: { startSec: number; endSec: number } | null;
  cuts?: readonly number[];
  avoid?: readonly { startSec: number; endSec: number }[];
  within?: readonly { startSec: number; endSec: number }[] | null;
  limit?: number;
} = {}): DepthWord[] {
  const { keywords = [], peak = null, cuts = [], avoid = [], within = null, limit = 6 } = options;
  const topics = new Set(keywords.flatMap((keyword) => keyword.toLowerCase().split(/\s+/)));
  const candidates: (DepthWord & { score: number })[] = [];
  for (const cue of cues) {
    const words = timedWords(cue);
    words.forEach((spoken, index) => {
      const plain = bare(spoken.text);
      const text = wallText(spoken.text);
      const word = text.toLocaleUpperCase();
      const letters = [...word].length;
      if (WEAK_WORDS.has(plain) && !topics.has(plain)) return;
      const number = /\d/.test(plain);
      // A masked swear word (f**k) is not one to put on a wall.
      if (!plain || STOP_WORDS.has(plain) || spoken.text.includes('*') || letters > 11 || (letters < 4 && !number)) return;
      const from = Math.max(0, spoken.startSec - LEAD_SEC, ...cuts.filter((cut) => cut <= spoken.startSec + 0.05));
      const until = Math.min(durationSec - 0.1, from + HOLD_SEC, ...cuts.filter((cut) => cut > spoken.startSec + 0.05));
      // On the frame grid, and clear of the cut itself.
      const first = Math.ceil(from * FPS - 0.001) + (from > 0 && cuts.includes(from) ? 1 : 0);
      const frames = Math.floor(until * FPS + 0.001) - 1 - first;
      const atSec = first / FPS;
      const length = frames / FPS;
      if (length < SHORTEST_SEC) return;
      const endSec = atSec + length;
      if (avoid.some((range) => range.startSec < endSec && range.endSec > atSec)) return;
      if (within && !within.some((range) => range.startSec <= atSec + 0.02 && range.endSec >= endSec - 0.02)) return;
      const last = index === words.length - 1 || SENTENCE_END.test(spoken.text);
      const score = (number ? 4 : 0) + (topics.has(plain) ? 4 : 0) + Math.min(letters, 8) / 2 + (last ? 2 : 0)
        + (/!["')\]]?$/.test(spoken.text) ? 1 : 0)
        + (peak && spoken.startSec >= peak.startSec - 0.05 && spoken.startSec < peak.endSec ? 4 : 0)
        // The first seconds decide whether someone keeps watching.
        + (spoken.startSec < 3 ? 3 : 0);
      candidates.push({ word, spoken: text, saidSec: spoken.startSec, atSec, durationSec: length, score });
    });
  }
  const chosen: DepthWord[] = [];
  for (const { score: _score, ...moment } of candidates.sort((a, b) => b.score - a.score || a.saidSec - b.saidSec)) {
    if (chosen.length >= limit) break;
    if (chosen.some((other) => Math.abs(other.atSec - moment.atSec) < GAP_SEC || other.word === moment.word)) continue;
    chosen.push(moment);
  }
  return chosen;
}

/** Size of the picture wordPictureAss is drawn on. */
export const WORD_PICTURE_SIZE = '1800x560';

/** Faces that are written, not set: their words keep the capitals of a sentence. */
const WRITTEN_FACES = new Set(['Caveat', 'Permanent Marker', 'Instrument Serif', 'Noto Serif', 'DejaVu Serif']);
/** Width of a capital, as a share of the type size, for the faces that are wider than Anton. */
const WIDE_LETTER = 0.68;

/**
 * The word in white on black, drawn by the caption renderer so every script is shaped as in the captions. `face` is the
 * style's lettering, for words it has letters for; other scripts use `scriptFont`.
 */
export function wordPictureAss({ word, spoken }: Pick<DepthWord, 'word' | 'spoken'>, face: string, scriptFont: string) {
  const latin = /^[\p{Script=Latin}\p{N}\p{P}\p{Sc}]+$/u.test(word);
  const written = WRITTEN_FACES.has(face);
  // A name or abbreviation keeps its own capitals (NASA, iPhone).
  const text = (latin && written ? (spoken === spoken.toLowerCase() ? spoken.charAt(0).toUpperCase() + spoken.slice(1) : spoken) : word)
    .replace(/[{}\\\r\n]/g, '');
  const size = latin && face === 'Anton' ? 300 : Math.min(300, Math.round(1700 / (Math.max(1, [...text].length) * WIDE_LETTER)));
  const bold = !latin || face.startsWith('Noto') || face.startsWith('DejaVu') || face === 'Caveat';
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: 1800\nPlayResY: 560\n[V4+ Styles]\n` +
    'Format: Name, Fontname, Fontsize, PrimaryColour, Bold, Alignment, BorderStyle, Outline, Shadow, MarginL, MarginR, MarginV\n' +
    `Style: W,${latin ? face : scriptFont},${size},&H00FFFFFF,${bold ? -1 : 0},5,1,0,0,0,0,0\n[Events]\nFormat: Layer, Start, End, Style, Text\n` +
    `Dialogue: 0,0:00:00.00,0:00:09.00,W,{\\q2}${text}\n`;
}
