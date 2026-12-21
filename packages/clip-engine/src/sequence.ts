import type { TemplateLook } from '@clip-network/shared';
import { timedWords, type TimedSpeechCue } from './caption-engine.js';
import type { SfxCue } from './sfx-engine.js';

type Rules = NonNullable<TemplateLook['sequence']>;
export type SequenceScene = { kind: Rules['trigger']; text: string; startSec: number; endSec: number; step?: number };
const ordinals = ['first','second','third','fourth','fifth'];
const numbers = ['one','two','three','four','five'];
const unit = /^(?:%|percent|hours?|minutes?|seconds?|years?|days?|months?|weeks?|dollars?|rupees?|users?|views?|subscribers?|km|kg|mph|gb|million|billion|thousand|crores?|lakh)$/i;
const clean = (text: string) => text.replace(/[.,!?;:]+$/u,'').toLowerCase();

/** Decisions are made once in finished time. Nothing is scheduled solely to fill a gap. */
export function planSequence(rules: Rules, cues: readonly TimedSpeechCue[], duration: number,
  occupied: readonly {startSec:number; endSec:number}[] = []): SequenceScene[] {
  const words = cues.flatMap(timedWords);
  const scenes: SequenceScene[] = [];
  if (duration < 5 || !Number.isFinite(duration)) return [];
  for (let i=0; i<words.length && scenes.length<rules.limit; i++) {
    const w=words[i]!, prev=words[i-1], next=words[i+1];
    const startSec=w.startSec;
    if (startSec < 0 || !Number.isFinite(startSec)) continue;
    const boundary = !prev || /[.!?।]$/.test(prev.text) || startSec-prev.endSec > 0.65;
    const token=clean(w.text);
    let text='', endSec=Math.min(duration-0.3,startSec+2.4);
    let step: number | undefined;
    if (rules.trigger==='QUESTION') {
      if (!boundary) continue;
      const line=words.slice(i,i+12);
      const stop=line.findIndex(p=>/[.!?।]$/.test(p.text));
      const answer=words[i+stop+1];
      if (stop<2 || !line[stop]!.text.endsWith('?') || !answer || answer.startSec>duration-1) continue;
      text=line.slice(0,stop+1).map(p=>p.text).join(' ').replace(/ though\?$/i,'?');
      if (text.length>46 || answer.startSec-startSec>5 || /^(?:we|you|i|they)\s+(?:how|what|where|why|when)\b/i.test(text) ||
          /\b(?:how|what|when|why|where)\b.+\b(?:how|what|when|why|where)\b/i.test(text)) continue;
      endSec=answer.startSec;
      // A follow-up question is still the setup. Hold through it if the reply follows promptly.
      const follow=words.slice(i+stop+1,i+stop+8);
      const last=follow.findIndex(p=>/[.!?।]$/.test(p.text));
      const reply=words[i+stop+last+2];
      if (last>=0 && follow[last]!.text.endsWith('?') && reply && reply.startSec-startSec<=4.5 &&
          reply.startSec<duration-1) endSec=reply.startSec;
      if (text.length>24*(endSec-startSec)) continue;
    } else if (rules.trigger==='MEASURE') {
      if (!/^[$€£₹]?\d+(?:[.,]\d+)*(?:%|x|×)?$/i.test(token) || /^(?:19|20)\d\d$/.test(token)) continue;
      text=w.text.replace(/[.,!?;:]+$/,'');
      const qualifier = words.slice(i+1,i+4);
      if (token.endsWith('%') && clean(next?.text ?? '') === 'of' && qualifier.length===3 &&
          qualifier[2]!.endSec-w.endSec<2 && /^(the|our|all)$/i.test(qualifier[1]!.text) &&
          /^[\p{L}]+$/u.test(clean(qualifier[2]!.text))) {
        text+=' '+qualifier.map(p=>clean(p.text)).join(' ');
      } else if (next && next.startSec-w.endSec<0.35 && unit.test(clean(next.text)) && !/[.!?]$/.test(w.text)) {
        text+=' '+clean(next.text);
        const tail=words[i+2];
        if (/^(thousand|million|billion|crores?|lakh)$/.test(clean(next.text)) && tail &&
            tail.startSec-next.endSec<0.35 && unit.test(clean(tail.text))) text+=' '+clean(tail.text);
      } else if (!/^[$€£₹]|[%x×]$/i.test(token)) continue;
      if (text.length>24) continue;
    } else {
      if (!boundary || !next) continue;
      const index=token==='step' ? numbers.indexOf(clean(next.text)) : ordinals.indexOf(token);
      if (index<0 || index!==scenes.length || (token!=='step' && !/[:,.]$/.test(w.text))) continue;
      step=index+1;
      text='STEP '+String(step).padStart(2,'0');
    }
    const last=scenes.at(-1);
    if (!Number.isFinite(endSec) || endSec-startSec<0.85 ||
        (last && (startSec-last.startSec<rules.gapSec || startSec<last.endSec+0.3)) ||
        scenes.some(s=>s.text.toLowerCase()===text.toLowerCase()) ||
        occupied.some(s=>startSec<s.endSec && endSec>s.startSec)) continue;
    scenes.push({kind:rules.trigger,text,startSec,endSec,...(step ? {step} : {})});
  }
  return rules.trigger==='STEPS' && scenes.length<2 ? [] : scenes;
}

export function sequenceSound(scenes: readonly SequenceScene[], enabled: boolean): SfxCue[] {
  if (!enabled) return [];
  return scenes.map(s=>({atSec:Math.max(0,s.startSec-0.11),preset:'SWIPE',gainDb:-19}));
}

/** A bounded preference among existing candidates, never a quota or a replacement for learned scores. */
export function sequenceFit(scenes: readonly SequenceScene[], text: string) {
  const first = scenes[0];
  if (!first) return 0;
  if (/\b(subscribe to|follow us|sponsored by|link in (the )?bio|promo code)\b/i.test(text)) return -0.08;
  const early = first.startSec < 6;
  const payoff = first.endSec-first.startSec >= 1.6;
  return 0.01 + (early ? 0.025 : 0) + (payoff ? 0.01 : 0) +
    (first.kind==='QUESTION' && /\b[A-Z]{2,}\b/.test(first.text) ? 0.01 : 0);
}

/** Make room for cards in the upper band, then resume the original detected close-up. */
export function sequenceShots<T extends {start:number;end:number}>(shots:readonly T[], scenes:readonly SequenceScene[]):T[] {
  if (!scenes.length) return [...shots];
  return scenes.reduce<T[]>((parts,s)=>parts.flatMap(p=>{
    if (p.end<=s.startSec || p.start>=s.endSec) return [p];
    return [{...p,end:s.startSec},{...p,start:s.endSec}].filter(v=>v.end-v.start>=0.45);
  }),[...shots]);
}
