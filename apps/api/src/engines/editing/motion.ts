import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { cpuStepMs, timedWords, type TimedSpeechCue } from '@clip-network/clip-engine';
import type { BrollInsert } from './media-plan.js';

export function quotePlan(speech: readonly TimedSpeechCue[], duration: number) {
  const words = speech.flatMap(timedWords);
  const choices = [];
  for (let i=0; i<words.length; i++) {
    const first = words[i]!;
    if (first.startSec < 4 || first.startSec > duration-4.1) continue;
    if (i && !/[.!?।]$/.test(words[i-1]!.text) && first.startSec - words[i-1]!.endSec < 0.6) continue;
    const line: typeof words = [];
    for (const word of words.slice(i,i+10)) {
      if (word.startSec-first.startSec > 3.1 || word.text.length > 15) break;
      line.push(word);
      if (!/[.!?।]$/.test(word.text)) continue;
      const text = line.map(w=>w.text).join(' ');
      if (line.length>=3 && text.length<=48 && text.length>=12) {
        const focus = line.reduce((best,w,j)=>w.text.length>line[best]!.text.length ? j : best,0);
        const atSec = first.startSec-0.2;
        choices.push({atSec,score:Math.min(32,text.length) + (/\d|\?/.test(text)?10:0)
          - (/^(so|um|uh|okay)\b/i.test(text)?18:0) - (/\b(it|that|them|though)[.!?]$/i.test(text)?14:0),props:{
          focus,words:line.map(w=>({text:w.text,at:Math.round((w.startSec-atSec)*30)})),
        }});
      }
      break;
    }
  }
  return choices.sort((a,b)=>b.score-a.score)[0];
}

/** Optional worker feature. Only transcript text and frame numbers enter the local composition. */
export async function motionInsert(directory: string, speech: readonly TimedSpeechCue[], duration: number): Promise<BrollInsert[]> {
  if (process.env['CLIP_MOTION_ENABLED'] !== 'true' &&
      (!process.env['CLIP_MOTION_BROWSER'] || !process.env['CLIP_MOTION_BUNDLE'])) return [];
  const plan = quotePlan(speech,duration);
  if (!plan) return [];
  const script = fileURLToPath(new URL('../../../scripts/motion/render.mjs',import.meta.url));
  const props = join(directory,'quote.json');
  const file = 'quote.mp4';
  await writeFile(props,JSON.stringify(plan.props));
  await promisify(execFile)(process.execPath,[script,join(directory,file),props],{timeout:cpuStepMs(60_000)});
  const panel = {atSec:plan.atSec,durationSec:3.6,label:'',still:false};
  return [{ file, source:'MOTION', atSec:panel.atSec,durationSec:panel.durationSec,panel }];
}
