/**
 * Fonts for writing systems the caption fonts do not cover. Without one, Chinese, Japanese or Korean words came out
 * as empty boxes: DejaVu, Noto Sans and the display fonts have no glyphs for them. The render image installs these
 * families (Debian fonts-noto-core and fonts-noto-cjk) and the editor serves the same files.
 */
const KANA = /[\u3041-\u30FF\u31F0-\u31FF\uFF66-\uFF9D]/;
const HANGUL = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7A3]/;
/** Chinese characters, kana and hangul with their punctuation and full-width forms. */
const CJK = '\\u1100-\\u11FF\\u2E80-\\u303F\\u3041-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7A3\\uF900-\\uFAFF\\uFF00-\\uFFEF\\u{20000}-\\u{323AF}';

const SCRIPTS: readonly (readonly [range: string, font: string])[] = [
  ['\\u0900-\\u097F\\uA8E0-\\uA8FF', 'Noto Sans Devanagari'],
  ['\\u0980-\\u09FF', 'Noto Sans Bengali'],
  ['\\u0A00-\\u0A7F', 'Noto Sans Gurmukhi'],
  ['\\u0A80-\\u0AFF', 'Noto Sans Gujarati'],
  ['\\u0B80-\\u0BFF', 'Noto Sans Tamil'],
  ['\\u0C00-\\u0C7F', 'Noto Sans Telugu'],
  ['\\u0C80-\\u0CFF', 'Noto Sans Kannada'],
  ['\\u0D00-\\u0D7F', 'Noto Sans Malayalam'],
  ['\\u0D80-\\u0DFF', 'Noto Sans Sinhala'],
  ['\\u0E00-\\u0E7F', 'Noto Sans Thai'],
];

/** One run of a script; joiners inside it stay with it. */
const RUNS = new RegExp([...SCRIPTS.map(([range]) => `([${range}][${range}\\u200C\\u200D]*)`), `([${CJK}]+)`].join('|'), 'gu');

/** The Noto family for Chinese, Japanese or Korean text: the same character is drawn differently in each. */
export function cjkFont(text: string) {
  return HANGUL.test(text) ? 'Noto Sans CJK KR' : KANA.test(text) ? 'Noto Sans CJK JP' : 'Noto Sans CJK SC';
}

/**
 * An ASS file with a font set on each run of such a script. Everything else on the line keeps its own font, and text
 * already in the right font (a Devanagari caption) is left alone.
 */
export function withScriptFonts(ass: string): string {
  RUNS.lastIndex = 0;
  if (!RUNS.test(ass)) return ass;
  const styles = new Map<string, string>();
  for (const [, name, font] of ass.matchAll(/^Style:\s*([^,]+),([^,]+),/gm)) styles.set(name!.trim(), font!.trim());
  return ass.split('\n').map((line) => {
    const match = /^(Dialogue: *[^,]*,[^,]*,[^,]*,([^,]*),(?:[^,]*,){5})(.*)$/s.exec(line);
    if (!match) return line;
    const own = styles.get(match[2]!.trim());
    const cjk = cjkFont(match[3]!);
    let current = own;
    // Override blocks are kept as they are, only read for the font they set.
    const text = match[3]!.split(/(\{[^}]*\})/).map((part) => {
      if (part.startsWith('{')) {
        for (const [, reset, font] of part.matchAll(/\\(?:(r)|fn([^\\}]*))/g)) current = reset ? own : font || own;
        return part;
      }
      return part.replace(RUNS, (run, ...groups) => {
        const index = groups.slice(0, SCRIPTS.length + 1).findIndex((group) => group !== undefined);
        const font = SCRIPTS[index]?.[1] ?? cjk;
        return font === current ? run : `{\\fn${font}}${run}{\\fn${current ?? ''}}`;
      });
    }).join('');
    return match[1] + text;
  }).join('\n');
}
