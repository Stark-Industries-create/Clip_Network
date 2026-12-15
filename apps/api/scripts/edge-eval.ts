/**
 * Edge and title quality of the rule-based clip picker on real captions (docs/CLIP_ENGINE_PLAN.md).
 *
 *   npx tsx scripts/edge-eval.ts <captions.json3> [--silences <ffmpeg silencedetect log>] [--src <engine src root>] [--list]
 *
 * Reads YouTube json3 captions, builds lines the way analysis does for a captioned recording, picks moments with
 * selectHighlights (AUTO lengths) from the engine under --src (default: this checkout's src, so a copy of an older
 * src can be measured with the same yardstick), and reports how the clips open, end and are titled. With
 * --silences (ffmpeg -af silencedetect=n=-35dB:d=0.3 on the recording's audio, as analysis runs it) caption words
 * are snapped to the measured pauses first, exactly as analysis does; without it, gaps between caption words stand in.
 */
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { groupWordsIntoCues, SENTENCE_END, type TimedSpeechCue } from '@clip-network/clip-engine';
import { flowCheck, hookStrength, isFillerLine, isSloppyTitle, opensDependent } from '../src/engines/editing/clip-context.js';

const args = process.argv.slice(2);
const valueOf = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const srcRoot = resolve(valueOf('--src') ?? 'src');
const silenceLog = valueOf('--silences');
const files = args.filter((a, i) => !a.startsWith('--') && !['--src', '--silences'].includes(args[i - 1] ?? ''));

const engine = await import(pathToFileURL(resolve(srcRoot, 'engines/editing/source-automation.ts')).href) as typeof import('../src/engines/editing/source-automation.js');
const analysis = await import(pathToFileURL(resolve(srcRoot, 'engines/editing/recording-analysis.ts')).href) as typeof import('../src/engines/editing/recording-analysis.js');
const timing = await import(pathToFileURL(resolve(srcRoot, 'engines/editing/speech-timing.ts')).href) as typeof import('../src/engines/editing/speech-timing.js');
const titles = await import(pathToFileURL(resolve(srcRoot, 'engines/editing/clip-titles.ts')).href) as typeof import('../src/engines/editing/clip-titles.js');

const LEADING_HESITATION = /^(?:um+|uh+|so|well|okay|ok|yeah|like|alright)\b/i;
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '-');

for (const file of files) {
  const words = analysis.parseJson3Words(JSON.parse(await readFile(file, 'utf8')));
  const lastWord = words.at(-1)!.endSec + 1;
  const pauses = silenceLog
    ? timing.readSilences(await readFile(silenceLog, 'utf8'), lastWord)
    : words.slice(1).flatMap((w, i) => (w.startSec - words[i]!.endSec >= 0.3 ? [{ startSec: words[i]!.endSec, endSec: w.startSec }] : []));
  if (silenceLog) timing.snapWordsToPauses(words, pauses);
  const cues: TimedSpeechCue[] = analysis.punctuateByPauses(groupWordsIntoCues(words, 32, 0.45), 0.45);
  const durationSec = Math.ceil(words.at(-1)!.endSec + 1);
  const picks = engine.selectHighlights({ durationSec, cues, pauses }, () => 60);
  const rows = picks.map((p) => {
    const first = p.cues[0]?.text ?? '';
    const last = p.cues.at(-1)?.text ?? '';
    const title = titles.speechTitle(p.transcript) ?? '';
    return {
      start: p.startSec, sec: p.endSec - p.startSec,
      opensFiller: isFillerLine(first) || LEADING_HESITATION.test(first.trim()),
      opensDependent: opensDependent(p.transcript),
      endsFiller: isFillerLine(last),
      endsMid: !SENTENCE_END.test(last.trim()),
      hook: hookStrength(p.transcript),
      flow: flowCheck(cues, p.startSec, p.endSec)?.score ?? 100,
      title, sloppy: isSloppyTitle(title),
      wordsOffClock: p.cues.some((c) => (c.words ?? []).some((w) => w.startSec < c.startSec - 1 || w.endSec > c.endSec + 1)),
    };
  });
  const n = rows.length;
  const count = (k: 'opensFiller' | 'opensDependent' | 'endsFiller' | 'endsMid' | 'sloppy' | 'wordsOffClock') => rows.filter((r) => r[k]).length;
  const mean = (k: 'sec' | 'hook' | 'flow') => (n ? Math.round((rows.reduce((s, r) => s + r[k], 0) / n) * 100) / 100 : 0);
  console.log(JSON.stringify({
    file, src: srcRoot, lines: cues.length, sentenceEnds: cues.filter((c) => SENTENCE_END.test(c.text.trim())).length, clips: n,
    opensOnFiller: pct(count('opensFiller'), n), opensDependent: pct(count('opensDependent'), n),
    endsOnFiller: pct(count('endsFiller'), n), endsMidSentence: pct(count('endsMid'), n),
    meanHook: mean('hook'), meanFlow: mean('flow'), meanSec: mean('sec'),
    sloppyTitles: pct(count('sloppy'), n), captionWordsOffClock: pct(count('wordsOffClock'), n),
  }, null, 1));
  if (args.includes('--list')) for (const r of rows) console.log(`${r.start.toFixed(1)}s ${r.sec.toFixed(1)}s hook=${r.hook} flow=${r.flow} | ${r.title}`);
}
