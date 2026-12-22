import { describe, expect, it } from 'vitest';
import { buildWordSyncedAss } from '../caption-engine.js';
import { withScriptFonts } from '../script-fonts.js';

const file = (text: string, font = 'DejaVu Sans') => `[V4+ Styles]\nStyle: A,${font},60,x\n[Events]\nDialogue: 0,0:00:00.00,0:00:01.00,A,,0,0,0,,${text}`;
const text = (ass: string) => ass.split(',,').at(-1);

describe('fonts for other writing systems', () => {
  it('draws Chinese words in a font that has them and leaves the English beside them alone', () => {
    expect(text(withScriptFonts(file('{\\k20}再来一次 {\\k30}JAI-OH, OK')))).toBe('{\\k20}{\\fnNoto Sans CJK SC}再来一次{\\fnDejaVu Sans} {\\k30}JAI-OH, OK');
  });

  it('tells Japanese and Korean from Chinese', () => {
    expect(withScriptFonts(file('日本語です'))).toContain('\\fnNoto Sans CJK JP}日本語です');
    expect(withScriptFonts(file('안녕 하세요'))).toContain('\\fnNoto Sans CJK KR}안녕');
    expect(withScriptFonts(file('สวัสดี'))).toContain('\\fnNoto Sans Thai}สวัสดี');
  });

  it('goes back to the font an override had set', () => {
    expect(text(withScriptFonts(file('{\\fnAnton\\b0}好 yes{\\r}好')))).toBe('{\\fnAnton\\b0}{\\fnNoto Sans CJK SC}好{\\fnAnton} yes{\\r}{\\fnNoto Sans CJK SC}好{\\fnDejaVu Sans}');
  });

  it('changes nothing for Latin captions or a Devanagari line already in its font', () => {
    const latin = file('Hello, "world"');
    expect(withScriptFonts(latin)).toBe(latin);
    const nepali = buildWordSyncedAss([{ startSec: 0, endSec: 1, text: 'नमस्ते साथी' }]);
    expect(withScriptFonts(nepali)).toBe(nepali);
  });
});
