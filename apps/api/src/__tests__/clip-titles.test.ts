import { describe, expect, it } from 'vitest';
import type { Prisma } from '@prisma/client';
import { isRecordingTitleFallback, momentTitle, retitleFromSpeech, speechTitle, uniqueTitle } from '../engines/editing/clip-titles.js';

const STREAM = '🌧️ STUCK INSIDE 🌧️ LA RAINSTORM 🌧️ FORTNITE TOURNAMENT W/ CLIX 🌧️ DESKTOP, REACTIONS, & GAMES 🌧️ HUGE ANNOUNCEMENT 🌧️ !CLIPPING';

describe('clip titles for moments without usable speech', () => {
  it('finds no speech title in silence or a few words', () => {
    expect(speechTitle('')).toBeNull();
    expect(speechTitle('uh yeah. go go!')).toBeNull();
    expect(speechTitle('I love this chocolate bar that is only in the UK.')).toBe('I love this chocolate bar that is only in the UK');
  });

  it('drops "like" said as a pause and prefers a line that fits whole', () => {
    expect(speechTitle('What like what is your record against Magnus over the last like 20 games?')).toBe('What is your record against Magnus over the last 20 games?');
    expect(speechTitle('I like what you did there with it.')).toBe('I like what you did there with it');
    expect(speechTitle('Have you ever in your whole life wondered why it is that all of these people keep on doing that? He lost the whole house on one hand.'))
      .toBe('He lost the whole house on one hand');
  });

  it('takes the line that says what the clip is about', () => {
    expect(speechTitle("Would you be down for it? For the past 2 years I've been getting beat in WWE. I just got myself into WrestleMania."))
      .toMatch(/WWE|WrestleMania/);
    expect(speechTitle('Do you ever think about certain things? He trained for the marathon without shoes.')).toBe('He trained for the marathon without shoes');
  });

  it('writes a shouted part of a line in normal letters and leaves names alone', () => {
    expect(speechTitle('I saw Speed TRYING TO GET OUT of harm.')).toBe('I saw Speed trying to get out of harm');
    expect(speechTitle('He played GTA for the NBA team in Texas.')).toBe('He played GTA for the NBA team in Texas');
  });

  it('names a silent moment after its recording and its position, within 100 characters', () => {
    const title = momentTitle(STREAM, 6127.9);
    expect(title.endsWith(' · 1:42:07')).toBe(true);
    expect(title.length).toBeLessThanOrEqual(100);
    expect(STREAM.startsWith(title.replace(/ · [\d:]+$/, ''))).toBe(true);
    expect(momentTitle('Short stream', 65)).toBe('Short stream · 1:05');
    expect(momentTitle('   ', 3)).toBe('Clip · 0:03');
  });

  it('recognises every form of the stand-in title, and nothing a person wrote', () => {
    expect(isRecordingTitleFallback(STREAM.slice(0, 100), STREAM)).toBe(true);
    expect(isRecordingTitleFallback(`${STREAM.slice(0, 100)} (part 7)`, STREAM)).toBe(true);
    expect(isRecordingTitleFallback(momentTitle(STREAM, 4000), STREAM)).toBe(true);
    expect(isRecordingTitleFallback(momentTitle('', 4000), '')).toBe(true);
    expect(isRecordingTitleFallback('Clix clutches the final circle', STREAM)).toBe(false);
    expect(isRecordingTitleFallback('Best of the stream · 1:00', STREAM)).toBe(false);
  });

  it('numbers a title only when another clip of the recording already has it', () => {
    expect(uniqueTitle('Hello there friends', new Set())).toBe('Hello there friends');
    expect(uniqueTitle('Hello there friends', new Set(['Hello there friends', 'Hello there friends (part 2)'])))
      .toBe('Hello there friends (part 3)');
  });
});

/** Just enough of a transaction client for retitleFromSpeech. */
function fakeTx(state: { title: string; sourceTitle: string; siblings: string[]; posts: { id: string; platform: string; captionText: string; status: string }[] }) {
  const updates: { clip: unknown[]; posts: unknown[] } = { clip: [], posts: [] };
  const tx = {
    channelVideo: { findUnique: async () => ({ title: state.sourceTitle }) },
    clipJob: {
      findMany: async () => state.siblings.map((title) => ({ title })),
      updateMany: async (args: { where: { title: string }; data: { title: string } }) => {
        updates.clip.push(args);
        if (args.where.title !== state.title) return { count: 0 };
        state.title = args.data.title;
        return { count: 1 };
      },
    },
    publishPost: {
      findMany: async () => state.posts.map((post) => ({ ...post, clipJob: { durationSec: 30 } })),
      updateMany: async (args: unknown) => { updates.posts.push(args); return { count: 1 }; },
    },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, updates };
}

describe('lines that make no title', () => {
  it('never titles a clip with swearing, and leaves it to the recording when nothing else was said', () => {
    expect(speechTitle('What the fuck is this place? We found a bunker under the old hotel.')).toBe('We found a bunker under the old hotel');
    expect(speechTitle('Holy fucking hell, look at that thing.')).toBeNull();
    expect(speechTitle('What the [ __ ] is this place doing here?')).toBeNull();
  });

  it('passes over supporters read out and lines that finish an earlier one', () => {
    expect(speechTitle('Thank you for the 16 months, FalseKing! I am moving to Japan next week.')).toBe('I am moving to Japan next week');
    expect(speechTitle('Because Marlon mocks him in Atlanta. The whole house caught fire in Atlanta.')).toBe('The whole house caught fire in Atlanta');
  });

  it('keeps two speakers apart', () => {
    expect(speechTitle('Smoking this is what I do - Appreciate that')).toBe('Smoking this is what I do');
  });
});

describe('retitleFromSpeech', () => {
  const clip = { id: 'c1', sourceVideoId: 'v1' };

  it('swaps a stand-in title for a line from the new transcript and updates unapproved captions', async () => {
    const oldTitle = `${STREAM.slice(0, 100)} (part 4)`;
    const state = { title: oldTitle, sourceTitle: STREAM, siblings: ['I love this chocolate bar that is only in the UK'],
      posts: [{ id: 'p1', platform: 'TIKTOK', captionText: `${oldTitle} #fortnite`, status: 'AWAITING_APPROVAL' }] };
    const { tx, updates } = fakeTx(state);
    const title = await retitleFromSpeech(tx, { ...clip, title: oldTitle }, 'Oh my gosh. I love this chocolate bar that is only in the UK.');
    expect(title).toBe('I love this chocolate bar that is only in the UK (part 2)');
    expect(state.title).toBe(title);
    expect(updates.posts).toEqual([expect.objectContaining({ data: { captionText: `${title} #fortnite` } })]);
  });

  it('keeps a title a person wrote, and a stand-in when the clip still has no usable speech', async () => {
    const own = fakeTx({ title: 'Clix wins it', sourceTitle: STREAM, siblings: [], posts: [] });
    expect(await retitleFromSpeech(own.tx, { ...clip, title: 'Clix wins it' }, 'We are going to win this whole tournament today.')).toBeNull();
    expect(own.updates.clip).toEqual([]);
    const silent = fakeTx({ title: momentTitle(STREAM, 90), sourceTitle: STREAM, siblings: [], posts: [] });
    expect(await retitleFromSpeech(silent.tx, { ...clip, title: momentTitle(STREAM, 90) }, 'go go go')).toBeNull();
  });

  it('does nothing when someone renamed the clip during the render', async () => {
    const stale = momentTitle(STREAM, 90);
    const { tx, updates } = fakeTx({ title: 'Renamed meanwhile', sourceTitle: STREAM, siblings: [], posts: [
      { id: 'p1', platform: 'TIKTOK', captionText: stale, status: 'AWAITING_APPROVAL' }] });
    expect(await retitleFromSpeech(tx, { ...clip, title: stale }, 'We are going to win this whole tournament today.')).toBeNull();
    expect(updates.posts).toEqual([]);
  });
});
