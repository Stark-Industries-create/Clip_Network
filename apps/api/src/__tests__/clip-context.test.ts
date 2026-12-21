import { describe, expect, it } from 'vitest';
import type { TimedSpeechCue } from '@clip-network/clip-engine';
import { clipsForRun, recordingLanguage } from '@clip-network/shared';
import { chapterList } from '../engines/discovery/topic-segments.js';
import { completeStory, continuesSentence, dropNearDuplicates, spokenText, storySpans, extendForContext, startsNextSegment, flowCheck, isReaction, opensDependent, usableModelTitle, withFlow } from '../engines/editing/clip-context.js';
import type { SelectedHighlight } from '../engines/editing/source-automation.js';
import { parseLlmPicks } from '../integrations/llm-highlights.js';

/** Lines spoken back to back (0.3 s apart), each 3 s long, starting at `at`. */
function speech(lines: string[], at = 10): TimedSpeechCue[] {
  return lines.map((text, i) => ({ startSec: at + i * 3.3, endSec: at + i * 3.3 + 3, text }));
}
function pick(cues: TimedSpeechCue[], first: number, last: number): SelectedHighlight {
  const startSec = cues[first]!.startSec;
  const range = cues.slice(first, last + 1);
  return {
    startSec, endSec: cues[last]!.endSec, rank: 50, contentType: 'CONVERSATION', transcript: range.map((c) => c.text).join(' '),
    cues: range.map((c) => ({ ...c, startSec: c.startSec - startSec, endSec: c.endSec - startSec })),
  };
}

describe('Clips that make sense on their own', () => {
  const talk = speech([
    'We tried the new engine last week.',          // 0
    'What happened when you lit it?',               // 1 question
    'It exploded on the pad.',                      // 2 answer, opens with "It"
    'Nobody was hurt.',                             // 3
    'So we rebuilt the whole thing',                // 4 runs on
    'in three days.',                               // 5
    'Can you believe that?',                        // 6 question
    'Honestly I still cannot.',                     // 7 answer
    'haha',                                         // 8 reaction
    'Anyway, back to the stream.',                  // 9
  ]);

  it('keeps the whole cut, padding included, within the longest clip', () => {
    const lines = [{ startSec: 10, endSec: 13, text: 'A complete thought.' }, { startSec: 13.3, endSec: 16.3, text: 'and another.' }];
    // The moment starts 10 s before its first line: adding the second line would make a 16.3 s cut.
    const padded = { ...pick(lines, 0, 0), startSec: 0 };
    expect(extendForContext(padded, lines, 600, { maxSec: 15 }).endSec).toBe(13);
    expect(extendForContext(padded, lines, 600, { maxSec: 17 }).endSec).toBe(16.3);
  });

  it('reaches back to the question an answer depends on', () => {
    const extended = extendForContext(pick(talk, 2, 3), talk, 600, { maxSec: 60 });
    expect(extended.startSec).toBe(talk[1]!.startSec);
    expect(extended.transcript.startsWith('What happened when you lit it?')).toBe(true);
    expect(extended.cues[0]!.startSec).toBe(0);
  });

  it('finishes the sentence, answers a closing question and keeps a short reaction', () => {
    const extended = extendForContext(pick(talk, 3, 4), talk, 600, { maxSec: 60 });
    expect(extended.endSec).toBe(talk[5]!.endSec);
    const question = extendForContext(pick(talk, 3, 6), talk, 600, { maxSec: 60 });
    expect(question.endSec).toBe(talk[8]!.endSec);
    expect(question.transcript.endsWith('Honestly I still cannot. haha')).toBe(true);
  });

  it('never grows past the length limit or into a neighbouring clip', () => {
    const original = pick(talk, 2, 3);
    expect(extendForContext(original, talk, 600, { maxSec: 60, notBefore: talk[1]!.endSec }).startSec).toBe(original.startSec);
    expect(extendForContext(original, talk, 600, { maxSec: 6 }).startSec).toBe(original.startSec);
  });

  it('does not reach across a long pause', () => {
    const paused = [...talk.slice(0, 2), ...speech(['It exploded on the pad.', 'Nobody was hurt.'], talk[1]!.endSec + 5)];
    expect(extendForContext(pick(paused, 2, 3), paused, 600, { maxSec: 60 }).startSec).toBe(paused[2]!.startSec);
  });

  it('grades the edges and says why', () => {
    expect(flowCheck(talk, talk[2]!.startSec, talk[3]!.endSec)).toEqual({ score: 65, reason: 'It opens on an answer whose question is cut off.' });
    expect(flowCheck(talk, talk[3]!.startSec, talk[4]!.endSec)?.reason).toBe('It ends in the middle of a sentence.');
    expect(flowCheck(talk, talk[0]!.startSec, talk[3]!.endSec)).toEqual({ score: 100, reason: 'It opens with its own setup and ends on a finished thought.' });
    expect(flowCheck(talk, 0, 5)).toBeNull();
  });

  it('checks again without stacking, and averages with the model view', () => {
    const once = withFlow({ ...pick(talk, 2, 3), scores: { context: 90 } }, talk);
    expect(once.scores?.context).toBe(Math.round((90 + 65) / 2));
    expect(once.rank).toBe(50 - 7);
    const twice = withFlow(once, talk);
    expect(twice.rank).toBe(once.rank);
    expect(twice.scores?.context).toBe(once.scores?.context);
    expect(twice.reasons?.flowCheck).toBe('It opens on an answer whose question is cut off.');
  });

  it('drops near-repeats: overlapping cuts and the same words said twice', () => {
    const a = { startSec: 0, endSec: 30, transcript: 'the rocket engine exploded on the pad and nobody was hurt at all today' };
    const overlapping = { startSec: 15, endSec: 45, transcript: 'something else entirely different words here now' };
    const repeated = { startSec: 300, endSec: 330, transcript: 'the rocket engine exploded on the pad and nobody was hurt at all' };
    const other = { startSec: 600, endSec: 630, transcript: 'a completely separate story about the launch weather and crowds' };
    expect(dropNearDuplicates([a, overlapping, repeated, other])).toEqual([a, other]);
  });

  it('keeps plain model titles and refuses bait', () => {
    expect(usableModelTitle('  "Engine explodes on the pad, nobody hurt."  ')).toBe('Engine explodes on the pad, nobody hurt');
    expect(usableModelTitle('YOU WILL NOT BELIEVE THIS')).toBeUndefined();
    expect(usableModelTitle('हमने नया चैनल शुरू किया')).toBe('हमने नया चैनल शुरू किया');
    expect(usableModelTitle('हामीले नयाँ च्यानल सुरु गर्यौं')).toBe('हामीले नयाँ च्यानल सुरु गर्यौं');
    expect(usableModelTitle("You won't believe what happened")).toBeUndefined();
    expect(usableModelTitle('Wow!!')).toBeUndefined();
    expect(usableModelTitle('x'.repeat(61))).toBeUndefined();
  });

  it('reads the model title and the reason per grade', () => {
    const picks = parseLlmPicks(JSON.stringify({ highlights: [{
      first_line: 2, last_line: 4, hook_score: 82, title: 'Engine explodes, team rebuilds in three days',
      reasons: { hook: 'Opens on an explosion.', flow: 'Question and answer are both inside.', value: 7, trend: '' },
    }] }), 0, 10, 5);
    expect(picks[0]).toMatchObject({
      title: 'Engine explodes, team rebuilds in three days',
      reasons: { hook: 'Opens on an explosion.', flow: 'Question and answer are both inside.' },
    });
    expect(picks[0]!.reasons).not.toHaveProperty('value');
  });
});

describe('Clips that end with their own story', () => {
  it('reads a lowercase line as the rest of a sentence a caption full stop cut', () => {
    expect(continuesSentence('explored a haunted museum in Vegas.')).toBe(true);
    expect(continuesSentence('Explored a haunted museum.')).toBe(false);
    expect(continuesSentence('"and then we left')).toBe(true);
    expect(continuesSentence('42 people came')).toBe(false);
  });

  it('finishes a sentence that a caption full stop cut in two', () => {
    const story = speech(['Brooke got to cook with a famous chef.', 'And Shelby.', 'explored a haunted museum in Vegas.', 'This is better than I imagined.']);
    const extended = extendForContext(pick(story, 0, 1), story, 600, { maxSec: 60 });
    expect(extended.transcript).toContain('haunted museum');
  });

  it('knows the lines that start the next segment', () => {
    expect(startsNextSegment('For our next wish, Addison wanted to swim with a whale shark.')).toBe(true);
    expect(startsNextSegment('Next up, the cooking round.')).toBe(true);
    expect(startsNextSegment('Moving on to the second question.')).toBe(true);
    expect(startsNextSegment('For our next few wishes, we brought MrBeast videos to them.')).toBe(true);
    expect(startsNextSegment('We are next to the ocean.')).toBe(false);
  });

  it('ends before the next segment starts', () => {
    const video = speech([
      'Why are wishes important?', 'They give kids a core memory to push them through.', "That's why we're doing this video.",
      'Absolutely.', 'For our next wish, Addison wanted to swim with a whale shark.', 'They are the biggest fish in the world.',
    ]);
    const extended = extendForContext(pick(video, 0, 5), video, 600, { maxSec: 60 });
    expect(extended.transcript).not.toContain('whale shark');
    expect(extended.endSec).toBe(video[3]!.endSec);
  });

  it('keeps a moment whole when the next segment starts too early to cut', () => {
    const video = speech(['Okay.', 'For our next wish, we went to Hawaii.', 'The kids loved it.', 'They swam every day.']);
    const extended = extendForContext(pick(video, 0, 3), video, 600, { maxSec: 60 });
    expect(extended.transcript).toContain('Hawaii');
  });
});

describe('Whole stories', () => {
  const wishes = [
    ...speech(['For our next wish, River wanted to meet me.', 'But I wanted to take it up a notch.', 'That button is hot.',
      'When you press it, a massive explosion will go off.', 'How does that make you feel?', 'Nervous.', 'Me too.'], 10),
    ...speech(['For our next wish, we went to Disney World.', 'The thirty of you get the whole park.', 'Are you ready?'], 40),
  ];

  it('splits a video into its stories at the lines that start the next one', () => {
    const spans = storySpans(wishes);
    expect(spans.some((span) => span.startSec === wishes[0]!.startSec && span.endSec === wishes[6]!.endSec)).toBe(true);
    expect(spans.some((span) => span.startSec === wishes[7]!.startSec)).toBe(true);
  });

  it('grows a moment on to the end of its story, keeping a strong opening line first', () => {
    const grown = completeStory(pick(wishes, 2, 3), wishes, storySpans(wishes), { maxSec: 150 });
    expect(grown.startSec).toBe(wishes[2]!.startSec);
    expect(grown.endSec).toBe(wishes[6]!.endSec);
    expect(grown.reasons?.story).toBeDefined();
  });

  it('keeps the line a moment starts inside, trimmed to the cut, when it grows the story', () => {
    // The moment starts a second into a strong opening line: the cut still plays the rest of that line.
    const inLine = { ...pick(wishes, 2, 3), startSec: wishes[2]!.startSec + 1 };
    const grown = completeStory(inLine, wishes, storySpans(wishes), { maxSec: 150 });
    expect(grown.startSec).toBe(inLine.startSec);
    expect(grown.transcript.startsWith('That button is hot.')).toBe(true);
    expect(grown.cues[0]).toMatchObject({ startSec: 0, text: 'That button is hot.' });
    expect(grown.cues[0]!.endSec).toBeCloseTo(2);
  });

  it('reaches back to the story start when the moment opens leaning on it', () => {
    const grown = completeStory(pick(wishes, 1, 3), wishes, storySpans(wishes), { maxSec: 150 });
    expect(grown.startSec).toBe(wishes[0]!.startSec);
  });

  it('keeps the moment when the story is too long or reaches a neighbouring clip', () => {
    const moment = pick(wishes, 2, 3);
    expect(completeStory(moment, wishes, storySpans(wishes), { maxSec: 10 })).toBe(moment);
    expect(completeStory(moment, wishes, storySpans(wishes), { maxSec: 150, notAfter: wishes[4]!.startSec })).toBe(moment);
  });
});

describe('spokenText', () => {
  it('drops a speaker mark left hanging at the end of a clip', () => {
    expect(spokenText([{ text: "My name's Treek. What's your name?" }, { text: '- Ellen. -' }])).toBe("My name's Treek. What's your name? - Ellen.");
    expect(spokenText([{ text: 'Over here >>' }])).toBe('Over here');
  });
  it('keeps marks between voices and words cut off mid-way', () => {
    expect(spokenText([{ text: 'Yeah, you gotta go. - My name' }])).toBe('Yeah, you gotta go. - My name');
    expect(spokenText([{ text: "we don't wash them for-" }])).toBe("we don't wash them for-");
  });
});

describe('clipsForRun', () => {
  it('says how many clips a run makes and what sets the number', () => {
    expect(clipsForRun(15 * 60, null, 50)).toEqual({ most: 5, setBy: 'LENGTH' });
    expect(clipsForRun(15 * 60, 3, 50)).toEqual({ most: 3, setBy: 'PLAN' });
    expect(clipsForRun(15 * 60, null, 2)).toEqual({ most: 2, setBy: 'MONTH' });
    expect(clipsForRun(60, 3, 10)).toEqual({ most: 1, setBy: 'LENGTH' });
  });
});

describe('recordingLanguage', () => {
  it('uses the language picked for the run, else the creator\'s', () => {
    expect(recordingLanguage('hi', 'en')).toBe('hi');
    expect(recordingLanguage(null, 'ne')).toBe('ne');
    expect(recordingLanguage(undefined, undefined)).toBe('auto');
  });
});

describe('chapterList', () => {
  // Two topics far apart in vocabulary, split by a long pause, each about two minutes long.
  const topic = (from: number, words: string, count: number) => Array.from({ length: count }, (_, i) => ({
    startSec: from + i * 6, endSec: from + i * 6 + 5, text: `${words} number ${i}.`,
  }));
  const cues = [...topic(0, 'Sharks swim deep oceans hunting fish near coral reefs', 20), ...topic(140, 'Rollercoasters loop fast tracks theme parks screaming riders', 20)];
  it('names each chapter by its own first sentence and counts the clips that start in it', () => {
    const chapters = chapterList(cues, [10, 30, 200]);
    expect(chapters).toHaveLength(2);
    expect(chapters[0]).toMatchObject({ startSec: 0, opening: 'Sharks swim deep oceans hunting fish near coral reefs number 0.', clips: 2 });
    expect(chapters[1]).toMatchObject({ startSec: 140, clips: 1 });
    expect(chapters[1]!.opening.startsWith('Rollercoasters loop')).toBe(true);
  });
  it('has no chapters without speech', () => {
    expect(chapterList([], [])).toEqual([]);
  });
});

describe('chapter openings', () => {
  const cue = (at: number, text: string) => ({ startSec: at, endSec: at + 1, text });
  it('skips a sentence left over from before the boundary', () => {
    const [chapter] = chapterList([cue(0, 'day. Then we flew to Hawaii'), cue(2, 'with all of them.'), cue(4, 'Oh, FIVE?! That is a lot.')], [], { minSegmentSec: 1 });
    expect(chapter!.opening).toBe('Then we flew to Hawaii with all of them.');
  });
  it('keeps a one or two word sentence with the next one', () => {
    const [chapter] = chapterList([cue(0, 'Oh, FIVE?! That is a lot of kids.')], [], { minSegmentSec: 1 });
    expect(chapter!.opening).toBe('Oh, FIVE?! That is a lot of kids.');
  });
});

describe('openings that lean on what came before, in every offered language', () => {
  it('reads Portuguese, Nepali and Hindi connectives and pronouns as dependent openings', () => {
    for (const line of ['Mas aí ele disse que não.', 'Então a gente foi embora.', 'E foi assim que tudo começou.', 'Porque ninguém avisou.',
      'Daí eu percebi o erro.', 'Ele nunca mais voltou.']) expect(opensDependent(line), line).toBe(true);
    for (const line of ['तर उसले केही भनेन।', 'त्यसैले हामीले छोड्यौं।', 'अनि त्यो दिन सबै बदलियो।', 'उनी कहिल्यै फर्किएनन्।',
      'लेकिन किसी ने नहीं सुना।', 'तो हम वहाँ से निकल गए।']) expect(opensDependent(line), line).toBe(true);
  });

  it('does not take English or romanised words that look like them for openers', () => {
    for (const line of ['AI is changing how we edit.', 'Dai ko kura sunnus.', 'E-commerce grew fast.', 'Nossa empresa cresceu.',
      'E. coli causes food poisoning.', 'E = mc² describes mass-energy equivalence.', 'Ela founded the company.', 'MAS is a protocol.',
      'मैले पहिलो पटक भिडियो बनाएँ।', 'हमने पहला वीडियो बनाया।']) expect(opensDependent(line), line).toBe(false);
  });

  it('keeps English reactions as they were and adds Portuguese and Devanagari laughter and surprise', () => {
    for (const line of ['hahaha', 'No way!', 'kkkkk', 'rsrsrs', 'Nossa!', 'Sério?', 'Meu Deus, olha isso', 'हाहाहा']) expect(isReaction(line), line).toBe(true);
    for (const line of ['WOW64 runs 32-bit applications.', 'The KKK was founded in 1865.', 'Nossa empresa cresceu.', 'Sério que você veio cedo', 'The lesson was simple.'])
      expect(isReaction(line), line).toBe(false);
  });

  it('flags a Nepali clip that opens on "but" right after its setup, and passes the cut that keeps the setup', () => {
    const talk = speech(['हामीले नयाँ च्यानल सुरु गर्यौं।', 'तर पहिलो महिना कसैले हेरेन।', 'अन्त्यमा एउटा भिडियो भाइरल भयो।']);
    expect(flowCheck(talk, talk[1]!.startSec, talk[2]!.endSec)?.reason).toMatch(/opens mid-thought/);
    expect(flowCheck(talk, talk[0]!.startSec, talk[2]!.endSec)?.score).toBe(100);
  });
});
