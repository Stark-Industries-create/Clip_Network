import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SfxPresetId } from '@clip-network/shared';

const rate = 48000;
const lengths = { BOOM: 0.87, WHOOSH: 0.54, SWIPE: 0.28, POP: 0.19 };

/** Deterministic stereo PCM. Falling sub and felt attack, or a moving band of air with a short tail. */
export function studioSample(kind: keyof typeof lengths) {
  const frames = Math.round(rate * lengths[kind]);
  const wav = Buffer.alloc(44 + frames * 4);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(frames * 4, 40);
  const tau = 2 * Math.PI;
  let seed = 81;
  for (let channel = 0; channel < 2; channel++) {
    let low = 0, high = 0;
    for (let i = 0; i < frames; i++) {
      const t = i / rate, x = i / frames;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = seed / 2147483648 - 1;
      const center = kind === 'SWIPE' ? 350 + 2400 * x : 180 + 1250 * (1 - x) ** 2;
      low += (noise - low) * (1 - Math.exp(-tau * center * 0.45 / rate));
      high += (noise - high) * (1 - Math.exp(-tau * center * 2 / rate));
      const air = high - low;
      const phase = tau * (54 * t + 3.1 * (1 - Math.exp(-38 * t)));
      const impact = (0.83 * Math.sin(phase) + 0.27 * Math.sin(phase * 2)) * Math.exp(-6.4*t)
        + air * 1.7 * Math.exp(-42*t);
      const sweep = air * 3.4 * Math.sin(Math.PI*x) ** 2 * Math.sqrt(channel ? x : 1-x);
      // Two short mechanical contacts as the focus frame settles, with a damped metal resonance.
      const contact = (age:number,hz:number) => age < 0 ? 0 :
        (0.85*noise*Math.exp(-360*age) + 0.42*Math.sin(tau*hz*age)*Math.exp(-110*age)
          + 0.23*Math.sin(tau*hz*2.7*age)*Math.exp(-185*age));
      const latch = kind === 'POP' ? contact(t,880)+0.76*contact(t-0.052,530) : 0;
      const sample = Math.tanh(kind === 'POP' ? latch : kind === 'BOOM' ? impact : sweep) * Math.min(1,t*650,(1-x)*20);
      wav.writeInt16LE(Math.round(31000 * sample),44 + 4*i + channel*2);
    }
  }
  return wav;
}

export async function studioSamples(directory: string, own: Partial<Record<SfxPresetId,string>>, signal=false) {
  const result = { ...own };
  for (const kind of ['BOOM','WHOOSH','SWIPE','POP'] as const) {
    if (kind==='POP' && !signal) continue;
    if (own[kind]) continue;
    const file = 'studio-' + kind.toLowerCase() + '.wav';
    await writeFile(join(directory,file),studioSample(kind));
    result[kind] = file;
  }
  return result;
}
