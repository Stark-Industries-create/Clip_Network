import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timedWords, type TimedSpeechCue, type ContextPanel, type SfxCue } from '@clip-network/clip-engine';
import type { BrollInsert } from './media-plan.js';

// Assets are selected by local meaning, not creator, platform, timestamps or a remotely supplied URL.
const collection = [
  { file:'microscope.webm', label:'Transistors', tags:['transistor','transistors','nanometer','nanometers'], priority:4 },
  { file:'die.webm', label:'Inside a chip', tags:['chip','chips','microchip','microchips','processor','processors','semiconductor','semiconductors'], priority:3 },
  { file:'package.webm', label:'Chip package', tags:['chip','chips','microchip','microchips'], priority:2 },
];
const technology = /\b(cpu|gpu|computer|computers|silicon|amd|chipset|processor|semiconductor|transistors?|nanometers?|fpga|laptop|microchips?|chiplet|manufacture|phone|gaming|electronics)\b/i;
const otherMeaning = /\b(potato|poker|chocolate|tortilla|fish|casino|snacks?|fries|cookies?)\b/i;
const credit = 'NISENet · Zoom Into a Microchip · CC BY 3.0 · excerpt';
export function signalPlan(cues: readonly TimedSpeechCue[], duration: number, count=2) {
  const words = cues.flatMap(timedWords);
  const candidates = words.flatMap((word,i)=>{
    const key = word.text.toLowerCase().replace(/[^a-z]/g,'');
    const context = words.slice(Math.max(0,i-18),i+19).map(w=>w.text).join(' ');
    if (!technology.test(context) || otherMeaning.test(context) || word.startSec>duration-3.5) return [];
    const atSec = Math.max(3.55,word.startSec-0.18);
    if (atSec-word.startSec>2.6) return [];
    const physical = /\b(big|size|dimensions?|inches|centimeters?|millimeters?|package)\b/i.test(context);
    return collection.filter(a=>a.tags.includes(key) &&
      (a.file==='microscope.webm' || (a.file==='package.webm')===physical)).map(a=>({
      ...a, atSec, key, score:a.priority + (word.startSec>=3.55 ? 1 : 0),
    }));
  }).sort((a,b)=>b.score-a.score || a.atSec-b.atSec);
  const selected: typeof candidates = [];
  for (const candidate of candidates) {
    if (selected.length>=Math.min(count,2)) break;
    if (selected.some(s=>s.file===candidate.file || Math.abs(s.atSec-candidate.atSec)<7 ||
      (s.key===candidate.key && s.file!=='microscope.webm'))) continue;
    selected.push(candidate);
  }
  return selected.sort((a,b)=>a.atSec-b.atSec).map(({file,label,atSec,key})=>{
    const panel: ContextPanel = { atSec,durationSec:Math.min(4.15,duration-atSec-1), still:false, credit, measure:file==='package.webm',
      label: file==='microscope.webm' && key.startsWith('nano') ? 'Microscope view' : label };
    return { file, panel, atSec, durationSec:panel.durationSec, source:'COLLECTION' as const };
  });
}

export async function signalInserts(directory:string, cues:readonly TimedSpeechCue[], duration:number, count:number):Promise<BrollInsert[]> {
  const items=signalPlan(cues,duration,count);
  for (const item of items) {
    await copyFile(fileURLToPath(new URL('../../../scripts/footage/'+item.file,import.meta.url)),join(directory,item.file));
  }
  return items;
}

export function signalTitle(cues:readonly TimedSpeechCue[], fallback:string) {
  const words=cues.flatMap(timedWords);
  const lines=words.map(w=>w.text).join(' ').split(/(?<=[.?!])\s+/);
  if ((!/^(?:what|why|how)\b.*\?$/i.test(lines[0]??'') || /\bit\b/i.test(lines[0]??'')) && /\b(?:chips?|microchips?)\b/i.test(lines.join(' ')) &&
      /\b(?:nanometers?|transistors?)\b/i.test(lines.join(' ')) && !otherMeaning.test(lines.join(' ')))
    return 'Inside a microchip';
  const question=lines.find(s=>s.length<=40 && s.split(' ').length>=3 &&
    /^(?:so )?(how|what|why|where|when|who)\b.*\?$/i.test(s));
  return question?.replace(/^so\s+/i,'').replace(/ though\?$/i,'?').replace(/^./,c=>c.toUpperCase()) ??
    lines.find(s=>s.length>=15 && s.length<=38 && /[.!]$/.test(s)) ?? fallback;
}

export function signalFit(cues:readonly TimedSpeechCue[], duration:number) {
  const plan=signalPlan(cues,duration);
  if (!plan.length) return 0;
  const text=cues.flatMap(timedWords).map(w=>w.text).join(' ');
  if (/\b(subscribe to|sponsored by|follow us|promo code)\b/i.test(text)) return -0.08;
  const opening=text.split(/(?<=[.?!])\s+/)[0] ?? '';
  if (/\b(?:let me (?:explain|simplify)|in simple terms|for example|layman language|here's why)\b[^.!?]{0,30}[.!]?$/i.test(text)) return -0.06;
  const direct=opening.length>=12 && opening.length<=48 && /^(?:so )?(how|what|why|where|when|who)\b.+\?$/i.test(opening);
  return (direct ? 0.027 : 0) + (opening.length<12 ? -0.025 : 0) +
    (plan.length===2 ? 0.032 : 0.02) + (plan[0]!.atSec<=7 ? 0.008 : 0) - (text.endsWith('?') ? 0.025 : 0);
}

export function signalSound(panels:readonly ContextPanel[], hook:boolean):SfxCue[] {
  const cues:SfxCue[] = hook ? [{preset:'BOOM',atSec:0.36,gainDb:-14}] : [];
  for(const p of panels) {
    cues.push({preset:'WHOOSH',atSec:p.atSec-0.23,gainDb:-13});
    if (p.credit) cues.push({preset:'POP',atSec:p.atSec+0.56,gainDb:-14});
  }
  return cues;
}
