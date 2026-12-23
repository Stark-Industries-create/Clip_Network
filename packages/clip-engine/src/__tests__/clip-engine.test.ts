import { describe, expect, it } from 'vitest';
import { evaluateClipCompliance } from '@clip-network/shared';
import {
  alignTranscriptToSpeechWindows,
  buildAutoSfxCuesForCuts,
  buildSfxMixFilterGraph,
  isSpeakerMark,
  timedWords,
  buildWordSyncedAss,
  SFX_PRESETS,
} from '../index.js';

describe('@clip-network/clip-engine', () => {
  it('generates word-synced ASS karaoke scripts and procedural SFX filter graphs', () => {
    expect(Object.keys(SFX_PRESETS)).toHaveLength(8);
    const cues = alignTranscriptToSpeechWindows(
      'Here we go chat! My clipping campaign got 30 million views yesterday.',
      [
        { startSec: 0.1, endSec: 1.4 },
        { startSec: 2.0, endSec: 5.5 },
      ],
    );
    expect(cues).toHaveLength(2);

    const ass = buildWordSyncedAss(cues, 'HIGH_ENERGY');
    expect(ass).toContain('[V4+ Styles]');
    expect(ass).toContain('\\kf');

    const sfxCues = buildAutoSfxCuesForCuts([4.5, 6.2, 8.0]);
    const graph = buildSfxMixFilterGraph({ cues: sfxCues });
    expect(graph.appliedCueCount).toBe(sfxCues.length);
    expect(graph.filterParts.join(';')).toContain('loudnorm=I=-14:TP=-2:LRA=11,aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,alimiter=limit=0.75:attack=1:release=50:level=disabled,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[aout]');
    // Without SFX the dialogue still gets a fixed format before loudnorm (FFmpeg 5.1 truncates otherwise).
    const plain = buildSfxMixFilterGraph({ cues: [] }).filterParts.join(';');
    expect(plain).toMatch(/^\[ac\]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,loudnorm=/);
  });

  it('enforces creator campaign requirements and disqualifies logos or low-value clickbait', () => {
    const pass = evaluateClipCompliance({
      transcript: 'We used the Microsoft Surface Laptop Ultra on Curry Barker film set.',
      caption: 'Stokes Twins rewrite the script on Curry Barker set.',
      requiredTopics: ['Microsoft', 'Curry Barker', 'Stokes Twins'],
      bannedKeywords: ['giveaway scam'],
      disallowLogos: true,
      hasAddedLogos: false,
    });
    expect(pass.passed).toBe(true);
    expect(pass.matchedTopics).toHaveLength(3);

    const fail = evaluateClipCompliance({
      transcript: 'Random unrelated gaming moment.',
      caption: "I CAN'T BELIEVE THAT HAPPENED!",
      requiredTopics: ['Microsoft', 'Curry Barker'],
      bannedKeywords: [],
      disallowLogos: true,
      hasAddedLogos: true,
    });
    expect(fail.passed).toBe(false);
    expect(fail.disqualifiersTriggered).toContain('LOGO_DETECTED');
    expect(fail.disqualifiersTriggered).toContain('LOW_VALUE_CLICKBAIT');
    expect(fail.disqualifiersTriggered).toContain('MISSING_REQUIRED_TOPIC');
  });
});

describe('caption speaker marks', () => {
  it('drops subtitle speaker dashes and >> marks from caption words', () => {
    expect(timedWords({ startSec: 0, endSec: 3, text: '- Are you? - No, I do not know who you are.' }).map((word) => word.text))
      .toEqual(['Are', 'you?', 'No,', 'I', 'do', 'not', 'know', 'who', 'you', 'are.']);
    expect(timedWords({ startSec: 0, endSec: 1, text: '>> Hello there' }).map((word) => word.text)).toEqual(['Hello', 'there']);
    expect(timedWords({ startSec: 0, endSec: 1, text: 'x', words: [
      { startSec: 0, endSec: 0.2, text: '-' }, { startSec: 0.2, endSec: 0.6, text: 'Yeah' }, { startSec: 0.6, endSec: 1, text: 'well-known' },
    ] }).map((word) => word.text)).toEqual(['Yeah', 'well-known']);
  });

  it('keeps hyphens inside words and minus numbers', () => {
    expect(isSpeakerMark('-')).toBe(true);
    expect(isSpeakerMark('—')).toBe(true);
    expect(isSpeakerMark('>>')).toBe(true);
    expect(isSpeakerMark('-5')).toBe(false);
    expect(isSpeakerMark('co-op')).toBe(false);
  });
});

describe('Encode time limit', () => {
  it('grows with the clip, so a long clip on a busy worker is not cut off at two minutes', async () => {
    const { encodeTimeoutMs } = await import('../stream-pipeline.js');
    expect(encodeTimeoutMs(0)).toBe(4 * 120_000);
    expect(encodeTimeoutMs(22)).toBe(4 * 230_000);
    expect(encodeTimeoutMs(54)).toBe(4 * 390_000);
  });
});
