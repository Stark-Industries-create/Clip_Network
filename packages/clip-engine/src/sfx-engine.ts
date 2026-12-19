import type { SfxPresetId } from '@clip-network/shared';

export interface SfxPresetSpec {
  id: SfxPresetId;
  label: string;
  durationSec: number;
  defaultGainDb: number;
  useCase: string;
  lavfiExpr: string;
}

export interface SfxCue {
  preset: SfxPresetId;
  atSec: number;
  gainDb?: number | undefined;
}

export const SFX_PRESETS: Readonly<Record<SfxPresetId, SfxPresetSpec>> = {
  WHOOSH: {
    id: 'WHOOSH',
    label: 'Transition Whoosh',
    durationSec: 0.35,
    defaultGainDb: -10,
    useCase: 'Fast scene cut or transition',
    lavfiExpr:
      'anoisesrc=color=pink:duration=0.35:sample_rate=48000,bandpass=f=900:width_type=h:w=1400,afade=t=in:st=0:d=0.12,afade=t=out:st=0.16:d=0.19',
  },
  POP: {
    id: 'POP',
    label: 'Hook Pop',
    durationSec: 0.14,
    defaultGainDb: -11,
    useCase: 'Opening hook or caption emphasis',
    lavfiExpr:
      'sine=frequency=520:duration=0.14:sample_rate=48000,asetrate=48000*1.25,aresample=48000,afade=t=in:st=0:d=0.01,afade=t=out:st=0.03:d=0.10',
  },
  RISER: {
    id: 'RISER',
    label: 'Tension Riser',
    durationSec: 1.2,
    defaultGainDb: -12,
    useCase: 'Build-up right before reveal',
    lavfiExpr:
      'anoisesrc=color=white:duration=1.2:sample_rate=48000,highpass=f=600,lowpass=f=3200,afade=t=in:st=0:d=1.05:curve=exp,afade=t=out:st=1.10:d=0.10',
  },
  BOOM: {
    id: 'BOOM',
    label: 'Sub Impact Boom',
    durationSec: 0.65,
    defaultGainDb: -9,
    useCase: 'Punchline or dramatic reveal landing',
    lavfiExpr:
      'sine=frequency=68:duration=0.65:sample_rate=48000,afade=t=in:st=0:d=0.015,afade=t=out:st=0.08:d=0.57:curve=exp',
  },
  CHIME: {
    id: 'CHIME',
    label: 'Insight Chime',
    durationSec: 0.45,
    defaultGainDb: -13,
    useCase: 'Key callout or tip',
    lavfiExpr:
      'sine=frequency=1046:duration=0.45:sample_rate=48000,afade=t=in:st=0:d=0.01,afade=t=out:st=0.06:d=0.39:curve=exp',
  },
  CASH: {
    id: 'CASH',
    label: 'Coin Clink',
    durationSec: 0.26,
    defaultGainDb: -13,
    useCase: 'A money amount appearing on screen',
    lavfiExpr:
      'sine=frequency=2637:duration=0.26:sample_rate=48000,afade=t=in:st=0:d=0.005,afade=t=out:st=0.02:d=0.24:curve=exp',
  },
  SWIPE: {
    id: 'SWIPE',
    label: 'Graphic Swipe',
    durationSec: 0.38,
    defaultGainDb: -14,
    useCase: 'A card, title or graphic sliding in',
    lavfiExpr:
      'anoisesrc=color=pink:duration=0.38:sample_rate=48000,highpass=f=1500,lowpass=f=7000,afade=t=in:st=0:d=0.18,afade=t=out:st=0.2:d=0.18',
  },
  GLITCH: {
    id: 'GLITCH',
    label: 'Digital Glitch',
    durationSec: 0.22,
    defaultGainDb: -11,
    useCase: 'Comedic cut or gaming roast beat',
    lavfiExpr:
      'anoisesrc=color=white:duration=0.22:sample_rate=48000,bandpass=f=2200:width_type=h:w=1800,tremolo=f=38:d=0.9,afade=t=out:st=0.12:d=0.10',
  },
};

/** One sample format, rate and layout for the dialogue track before mixing and loudness normalisation. */
const NORMALISED_AUDIO = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';
/**
 * After loudnorm, FFmpeg 5.1 (the production image) leaves the channel layout open and then cannot pick one for
 * the encoder ("Cannot select channel layout"), so the last step names it again.
 * The limiter needs it named before it too: straight after the resample, 5.1 refused the whole filter graph of some
 * clips (cropped ones and ones with a transition), which then could not render at all. Newer versions accept it.
 *
 * Single-pass loudnorm with TP=-1.5 still left finished clips at -0.9 dBTP: resampling back to 48 kHz and AAC
 * encoding push peaks up again. Aiming at -2 and a limiter after the resample (-2.5 dBFS sample peak, no make-up
 * gain) keep the finished file under the -1 dBTP the LOUDNESS check asks for, at about the same loudness.
 */
const PEAK_LIMITER = 'alimiter=limit=0.75:attack=1:release=50:level=disabled';
const LOUDNORM_OUT = `loudnorm=I=-14:TP=-2:LRA=11,aresample=48000,${NORMALISED_AUDIO},${PEAK_LIMITER},${NORMALISED_AUDIO}`;

export function buildSfxMixFilterGraph(params: {
  cues: readonly SfxCue[];
  baseAudioLabel?: string | undefined;
  outputLabel?: string | undefined;
  /** Recorded effects (plain file names in the render folder) used instead of the synthesized ones. */
  samples?: Partial<Record<SfxPresetId, string>> | undefined;
}): { filterParts: string[]; outputLabel: string; appliedCueCount: number } {
  const baseLabel = params.baseAudioLabel ?? 'ac';
  const outLabel = params.outputLabel ?? 'aout';
  const valid = params.cues
    .filter((c) => Number.isFinite(c.atSec) && c.atSec >= 0)
    .sort((a, b) => a.atSec - b.atSec);

  if (valid.length === 0) {
    return {
      // Fix the format before loudnorm: on FFmpeg 5.1 (Debian 12, the production image) a bare loudnorm
      // after concat in a graph that also carries video stops the audio after ~6.6 s, leaving the rest
      // of the clip silent. amix (the SFX branch below) happens to normalise the frames the same way.
      filterParts: [`[${baseLabel}]${NORMALISED_AUDIO},${LOUDNORM_OUT}[${outLabel}]`],
      outputLabel: outLabel,
      appliedCueCount: 0,
    };
  }

  const filterParts: string[] = [];
  const mixInputs: string[] = [`[${baseLabel}]`];

  valid.forEach((cue, idx) => {
    const spec = SFX_PRESETS[cue.preset];
    const delayMs = Math.max(0, Math.round(cue.atSec * 1000));
    const gainDb = cue.gainDb ?? spec.defaultGainDb;
    const label = `sfx_${idx}`;
    // A recorded sample plays at most 4 s, from its start.
    const sample = params.samples?.[cue.preset];
    const source = sample ? `amovie=${sample},atrim=0:4,asetpts=PTS-STARTPTS,aresample=48000` : spec.lavfiExpr;
    filterParts.push(
      `${source},aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,volume=${gainDb}dB,adelay=${delayMs}|${delayMs}[${label}]`,
    );
    mixInputs.push(`[${label}]`);
  });

  filterParts.push(
    `[${baseLabel}]${NORMALISED_AUDIO}[sfx_base]`,
    `${['[sfx_base]', ...mixInputs.slice(1)].join('')}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0,` +
      `${LOUDNORM_OUT}[${outLabel}]`,
  );

  return { filterParts, outputLabel: outLabel, appliedCueCount: valid.length };
}

export interface SoundDesignInput {
  /** Spoken lines on the finished timeline. */
  cues: readonly { startSec: number; endSec: number; text: string }[];
  durationSec: number;
  /** Words worth a chime when a sentence ends on them (the creator's topics); numbers always count. */
  keywords?: readonly string[];
  /** Loud moments found in the recording (shouts, impacts), on the finished timeline. */
  loudMoments?: readonly number[];
  /** Where zoom punch-ins start. */
  punchIns?: readonly number[];
  /**
   * The clip opens on its first word (a short-form hook): a low hit plays under it at 0 s, quiet enough to sit
   * below the voice, instead of a pop before the first word.
   */
  hookHit?: boolean;
  /**
   * What the viewer sees appear, on the finished timeline: an editor puts a sound on each. A number card (MONEY
   * when it is an amount of money), an emoji sticker, a cutaway shot. These sounds belong to the picture, so they
   * play quietly under speech instead of waiting for a pause.
   */
  events?: readonly SoundEvent[];
  /** PUNCHY: five effects, one more for each 4.5 s past 22 s, up to ten; SUBTLE: up to three, the quieter kinds. */
  profile: 'SUBTLE' | 'PUNCHY';
}

/** Something that appears on screen and gets its own sound (see `SoundDesignInput.events`). */
export interface SoundEvent { kind: 'CARD' | 'MONEY' | 'STICKER' | 'CUTAWAY'; atSec: number }

/** The sound each kind of event gets, where it starts relative to the event, how loud, and how much it matters. */
const EVENT_SOUNDS: Readonly<Record<SoundEvent['kind'], { preset: SfxPresetId; leadSec: number; gainDb: number; priority: number }>> = {
  // The clink lands with the number; the swipe and whoosh start just before what they bring in.
  MONEY: { preset: 'CASH', leadSec: 0, gainDb: -14, priority: 1.5 },
  CARD: { preset: 'SWIPE', leadSec: 0.12, gainDb: -16, priority: 2.5 },
  CUTAWAY: { preset: 'WHOOSH', leadSec: 0.25, gainDb: -16, priority: 2.5 },
  STICKER: { preset: 'POP', leadSec: 0, gainDb: -19, priority: 3.5 },
};
/** Sounds tied to the picture may sit this close to another effect: they follow the edit, not the speech. */
const EVENT_SPACING_SEC = 0.9;

/** At least this much silence around an effect, so it never lands on a word. */
const SFX_CLEARANCE_SEC = 0.05;
/** Effects closer than this crowd each other. */
const SFX_SPACING_SEC = 3;

/**
 * Sound design for a clip from its speech and its moments, never on top of a word: a pop before the first
 * word, a boom on loud moments, a whoosh into each zoom (quieter under speech when there is no pause), a
 * chime after a sentence that ends on a number or
 * key word, and a riser into the closing line. Effects need a pause long enough to hold them (the riser
 * excepted: it fades in under the line before the last one, quietly), keep three seconds apart, and are
 * capped per clip; the strongest kinds win.
 */
export function planSoundDesign(input: SoundDesignInput): SfxCue[] {
  const cues = [...input.cues].sort((a, b) => a.startSec - b.startSec);
  const quiet = (from: number, length: number) => from >= 0 && from + length <= input.durationSec &&
    !cues.some((cue) => cue.startSec < from + length + SFX_CLEARANCE_SEC && cue.endSec > from - SFX_CLEARANCE_SEC);
  const candidates: { cue: SfxCue; priority: number; event?: boolean }[] = [];
  const add = (preset: SfxPresetId, atSec: number, priority: number, gainDb?: number) => {
    const at = Math.round(atSec * 100) / 100;
    if (quiet(at, SFX_PRESETS[preset].durationSec)) candidates.push({ cue: { preset, atSec: at, ...(gainDb !== undefined ? { gainDb } : {}) }, priority });
  };
  // Loud moments land hardest.
  for (const t of input.loudMoments ?? []) add('BOOM', t, 1);
  // Into each zoom: the whoosh ends as the zoom starts. A soft airy sound, so with no pause to hold it,
  // it still plays, quieter, under the words (fast talkers rarely leave a gap before an emphatic line).
  for (const t of input.punchIns ?? []) {
    const at = Math.max(0, t - SFX_PRESETS.WHOOSH.durationSec - SFX_CLEARANCE_SEC);
    if (quiet(at, SFX_PRESETS.WHOOSH.durationSec)) add('WHOOSH', at, 2, -16);
    else candidates.push({ cue: { preset: 'WHOOSH', atSec: Math.round(at * 100) / 100, gainDb: -22 }, priority: 2 });
  }
  // Opening: a short pop just before the first word (or at the start when speech starts at once). A clip that
  // opens on its first word gets a low hit under it instead: a sub-bass boom does not mask speech.
  const first = cues[0];
  if (input.hookHit) candidates.push({ cue: { preset: 'BOOM', atSec: 0, gainDb: -18 }, priority: 0 });
  else add('POP', first ? Math.max(0.05, first.startSec - SFX_PRESETS.POP.durationSec - 0.1) : 0.05, 3, -15);
  for (const event of input.events ?? []) {
    const sound = EVENT_SOUNDS[event.kind];
    const at = Math.round(Math.max(0, event.atSec - sound.leadSec) * 100) / 100;
    if (at + 0.1 < input.durationSec) candidates.push({ cue: { preset: sound.preset, atSec: at, gainDb: sound.gainDb }, priority: sound.priority, event: true });
  }
  // A chime after a sentence that ends on a number or key word.
  const keys = (input.keywords ?? []).map((k) => k.toLowerCase());
  for (const cue of cues) {
    const words = cue.text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
    const last = words.at(-1) ?? '';
    if (/[.!]["')\]]?$/.test(cue.text.trim()) && (/\d/.test(last) || keys.includes(last))) add('CHIME', cue.endSec + 0.08, 4);
  }
  // A riser into the closing line, when that line follows a pause.
  if (input.profile === 'PUNCHY' && cues.length >= 3 && input.durationSec >= 12) {
    const closing = cues.at(-1)!;
    const before = cues.at(-2)!;
    const riser = SFX_PRESETS.RISER.durationSec;
    if (closing.startSec - before.endSec >= 0.3 && closing.startSec - riser >= 0) {
      candidates.push({ cue: { preset: 'RISER', atSec: Math.round((closing.startSec - riser - 0.03) * 100) / 100, gainDb: -20 }, priority: 5 });
    }
  }
  // A longer clip carries more edits, so more sounds: about one every 4.5 s past the first 22 s.
  const cap = input.profile === 'PUNCHY' ? Math.min(10, 5 + Math.max(0, Math.floor((input.durationSec - 22) / 4.5))) : 3;
  const allowed = input.profile === 'PUNCHY' ? null : new Set<SfxPresetId>(['BOOM', 'POP', 'WHOOSH', 'CASH', 'SWIPE']);
  const kept: { cue: SfxCue; event: boolean }[] = [];
  for (const { cue, event = false } of candidates.sort((a, b) => a.priority - b.priority || a.cue.atSec - b.cue.atSec)) {
    if (kept.length >= cap) break;
    if (allowed && !allowed.has(cue.preset)) continue;
    // Two sounds of the picture may sit close together; anything else keeps three seconds clear.
    if (kept.some((other) => Math.abs(other.cue.atSec - cue.atSec) < (event && other.event ? EVENT_SPACING_SEC : SFX_SPACING_SEC))) continue;
    kept.push({ cue, event });
  }
  return kept.map((k) => k.cue).sort((a, b) => a.atSec - b.atSec);
}

export function buildAutoSfxCuesForCuts(segmentDurationsSec: readonly number[]): SfxCue[] {
  const cues: SfxCue[] = [{ preset: 'POP', atSec: 0.1 }];
  let cursor = 0;
  for (let i = 0; i < segmentDurationsSec.length - 1; i += 1) {
    cursor += segmentDurationsSec[i] ?? 0;
    cues.push({
      preset: i % 2 === 0 ? 'WHOOSH' : 'GLITCH',
      atSec: Math.max(0, Math.round((cursor - 0.1) * 100) / 100),
    });
  }
  const total = segmentDurationsSec.reduce((a, b) => a + b, 0);
  if (total >= 10) {
    cues.push({ preset: 'BOOM', atSec: Math.round(total * 0.78 * 100) / 100 });
  }
  return cues;
}
