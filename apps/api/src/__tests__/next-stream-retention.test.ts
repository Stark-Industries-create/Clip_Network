import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { buildServer } from '../server.js';
import { parseRecordingInfo, parseRecordingLink, parseWatchPageRecording, type RecordingInfo, type RecordingLink } from '../engines/editing/recording-sources.js';
import { parseDraftMoments, planForReplay } from '../engines/editing/replays.js';
import { audioDownloadTimeoutMs, clampSegment, draftMoments, shiftManifestToRecording, wholeWordsSpan } from '../engines/editing/recording-analysis.js';
import { clipBudget, sharedAnalysisId, sourceSegment } from '../engines/editing/source-automation.js';
import { isShortForm, publishedBeforeWatching, scanWorkspaceChannels } from '../engines/editing/channel-monitor.js';
import { listJobs } from '../services/admin-jobs.js';
import { cohortWeek, computeRetention, onboardingVariant, percentile } from '../services/retention-metrics.js';
import { collectEvents, recordEvents, short } from '../services/notifications.js';
import { clipCaptionCacheKey, clipSpeechCues, savedClipWords } from '../engines/editing/render-clip.js';

describe('Next-stream retention: reading a pasted replay', () => {
  it('accepts replay links on each platform and rejects channels', () => {
    expect(parseRecordingLink('twitch.tv/videos/2345678901')).toEqual({ platform: 'TWITCH', videoUrl: 'https://www.twitch.tv/videos/2345678901', slug: null });
    expect(parseRecordingLink('https://www.twitch.tv/Shroud/videos/2345678901')?.slug).toBe('shroud');
    expect(parseRecordingLink('https://youtu.be/dQw4w9WgXcQ?t=40')?.videoUrl).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(parseRecordingLink('youtube.com/live/dQw4w9WgXcQ')?.platform).toBe('YOUTUBE');
    expect(parseRecordingLink('https://kick.com/xqc/videos/1b2c3d4e-0000-1111-2222-333344445555'))
      .toEqual({ platform: 'KICK', videoUrl: 'https://kick.com/xqc/videos/1b2c3d4e-0000-1111-2222-333344445555', slug: 'xqc' });
    expect(parseRecordingLink('twitch.tv/shroud')).toBeNull();
    expect(parseRecordingLink('youtube.com/@mkbhd')).toBeNull();
    expect(parseRecordingLink('https://evil.example/videos/123456')).toBeNull();
    expect(parseRecordingLink('https://user:pw@twitch.tv/videos/2345678901')).toBeNull();
  });

  it('reads the channel from what the platform reports', () => {
    const twitch = parseRecordingLink('twitch.tv/videos/2345678901')!;
    const info = parseRecordingInfo(twitch, '[download] noise\n["2345678901","Late night ranked",14400,null,1795550348,"was_live","Shroud","shroud",null,null]');
    expect(info).toMatchObject({
      externalVideoId: 'v2345678901', durationSec: 14400, live: false,
      channel: { handle: 'shroud', displayName: 'shroud', channelUrl: 'https://www.twitch.tv/shroud' },
    });
    const youtube = parseRecordingLink('youtu.be/dQw4w9WgXcQ')!;
    expect(parseRecordingInfo(youtube, '["dQw4w9WgXcQ","Stream",3600,null,null,"is_live","@creator","Creator","UCabcdefghijklmnopqrstuv","Creator"]'))
      .toMatchObject({ live: true, channel: { handle: 'creator', channelUrl: 'https://www.youtube.com/@creator' } });
    expect(parseRecordingInfo(youtube, 'not json')).toBeNull();
  });

  it('reads a finished YouTube video from its watch page and leaves anything unclear to yt-dlp', () => {
    const link = parseRecordingLink('youtu.be/dQw4w9WgXcQ')!;
    const page = (video: object = {}, status = 'OK', live?: object) => `<script>var ytInitialPlayerResponse = ${JSON.stringify({
      playabilityStatus: { status },
      videoDetails: {
        videoId: 'dQw4w9WgXcQ', title: 'A "quoted" }; title', lengthSeconds: '888', channelId: 'UCabcdefghijklmnopqrstuv', author: 'Creator Name',
        thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/a.jpg' }, { url: 'https://i.ytimg.com/b.jpg' }] }, ...video,
      },
      microformat: { playerMicroformatRenderer: { ownerProfileUrl: 'http://www.youtube.com/@Creator', publishDate: '2026-09-30T06:28:21-07:00', liveBroadcastDetails: live } },
    })};var meta = {};</script>`;
    expect(parseWatchPageRecording(link, page())).toEqual({
      platform: 'YOUTUBE', externalVideoId: 'dQw4w9WgXcQ', videoUrl: link.videoUrl, title: 'A "quoted" }; title', durationSec: 888,
      thumbnailUrl: 'https://i.ytimg.com/b.jpg', publishedAt: new Date('2026-09-30T13:28:21Z'), live: false,
      channel: { handle: 'Creator', displayName: 'Creator Name', channelUrl: 'https://www.youtube.com/@Creator' },
    });
    for (const unclear of [
      page({}, 'LOGIN_REQUIRED'), page({ isLive: true }), page({ isUpcoming: true }), page({ isPostLiveDvr: true }), page({ lengthSeconds: '0' }),
      page({ videoId: 'another1234' }), page({}, 'OK', { isLiveNow: true }), '<html>Before you continue</html>', 'ytInitialPlayerResponse = {"cut',
    ]) expect(parseWatchPageRecording(link, unclear)).toBeNull();
  });
});

describe('Next-stream retention: long replays on a small plan', () => {
  const plan = { monthlyAnalysisHours: 5, maxRecordingHours: 2, maxRunHours: null };
  const base = { plan, analysisSecondsUsed: 0, clipsUsed: 0, clipLimit: 10, alreadyCharged: false };

  it('offers the first allowed stretch of a four-hour replay on Free', () => {
    const result = planForReplay({ ...base, durationSec: 4 * 3600, segment: null });
    expect(result.maxSegmentSec).toBe(7200);
    expect(result.suggestedSegment).toEqual({ startSec: 0, endSec: 7200 });
  });

  it('takes a chosen part within the plan and refuses parts that do not fit', () => {
    const ok = planForReplay({ ...base, durationSec: 4 * 3600, segment: { startSec: 3600, endSec: 3 * 3600 } });
    expect(ok).toMatchObject({ error: null, suggestedSegment: null, segment: { startSec: 3600, endSec: 10800 } });
    expect(ok.estimate.verdict).toBe('OK');
    expect(planForReplay({ ...base, durationSec: 4 * 3600, segment: { startSec: 0, endSec: 3 * 3600 } }).error).toContain('at most 2 h');
    expect(planForReplay({ ...base, durationSec: 4 * 3600, segment: { startSec: 0, endSec: 30 } }).error).toContain('at least 1 minute');
    // Hours left this month cap the part too.
    expect(planForReplay({ ...base, analysisSecondsUsed: 4 * 3600, durationSec: 4 * 3600, segment: null }).maxSegmentSec).toBe(3600);
  });

  it('clips a short replay whole', () => {
    expect(planForReplay({ ...base, durationSec: 5400, segment: null })).toMatchObject({ segment: null, suggestedSegment: null, error: null });
  });

  it('moves a segment analysis back onto the recording timeline', () => {
    expect(clampSegment({ startSec: -5, endSec: 99999 }, 7200)).toEqual({ startSec: 0, endSec: 7200 });
    // The whole recording's audio is downloaded even for a part, so the limit follows the recording's length.
    expect(audioDownloadTimeoutMs(5 * 3600)).toBe(7_200_000);
    expect(audioDownloadTimeoutMs(60)).toBe(300_000);
    expect(clampSegment({ startSec: 100, endSec: 130 }, 7200)).toBeNull();
    const { manifest, highlights } = shiftManifestToRecording({
      durationSec: 600, cues: [{ startSec: 1, endSec: 2, text: 'hi', words: [{ startSec: 1, endSec: 1.5, text: 'hi' }] }],
      beats: [3], peaks: [4], scenes: [], pauses: [{ startSec: 5, endSec: 6 }],
    }, [{ startSec: 10, endSec: 40, cues: [{ startSec: 0, endSec: 1, text: 'x' }] }], 3600, 14400);
    expect(manifest.durationSec).toBe(14400);
    expect(manifest.cues[0]).toMatchObject({ startSec: 3601, endSec: 3602, words: [{ startSec: 3601, endSec: 3601.5 }] });
    expect(manifest.beats).toEqual([3603]);
    expect(manifest.pauses).toEqual([{ startSec: 3605, endSec: 3606 }]);
    // A highlight's own cues stay relative to the highlight.
    expect(highlights[0]).toMatchObject({ startSec: 3610, endSec: 3640, cues: [{ startSec: 0, endSec: 1 }] });
    expect(sharedAnalysisId('v1', { startSec: 3600, endSec: 10800 })).toBe('v1@3600-10800');
    expect(sharedAnalysisId('v1', null)).toBe('v1');
    // About one clip per 10 minutes analysed: a 20-minute part of a 5-hour recording gets 2, not 30.
    expect(clipBudget({ durationSec: 18000, segment: { startSec: 5400, endSec: 6600 } })).toBe(7);
    expect(clipBudget({ durationSec: 18000 })).toBe(37);
    expect(sourceSegment({ segmentStartSec: 10, segmentEndSec: 5 })).toBeNull();
  });

  it('clips only broadcasts published after watching was switched on', () => {
    const on = new Date('2026-11-20T12:00:00Z');
    expect(publishedBeforeWatching(on, new Date('2026-11-19T00:00:00Z'))).toBe(true);
    expect(publishedBeforeWatching(on, new Date('2026-11-21T00:00:00Z'))).toBe(false);
    expect(publishedBeforeWatching(null, new Date('2026-11-19T00:00:00Z'))).toBe(false);
  });

  it('leaves Shorts and other short-form videos for "Find clips" instead of clipping them automatically', () => {
    expect(isShortForm(29)).toBe(true);
    expect(isShortForm(179)).toBe(true);
    expect(isShortForm(180)).toBe(false);
    expect(isShortForm(1610)).toBe(false);
    // Unknown length (a live broadcast, or a listing without lengths) is measured by the analysis instead.
    expect(isShortForm(0)).toBe(false);
    expect(isShortForm(undefined)).toBe(false);
  });
});

describe('Instant: moments from captions before the full analysis', () => {
  // Ten minutes of captions: sentences a second and a half apart, each word 0.3 s.
  const sentences = ['Wait what just happened there?', 'No way he actually hit that shot!', 'That was the craziest play of the whole night.',
    'Chat, did you see that?', 'Okay okay we are back.'];
  const words = Array.from({ length: 120 }, (_, i) => sentences[i % sentences.length]!).flatMap((sentence, i) =>
    sentence.split(' ').map((text, k) => ({ startSec: i * 5 + k * 0.3, endSec: i * 5 + k * 0.3 + 0.28, text })));

  it('picks moments from the words alone, strongest first, on the recording timeline', () => {
    const moments = draftMoments(words, 600, 5400, (text) => (text.includes('!') ? 90 : 50));
    expect(moments.length).toBeGreaterThan(0);
    expect(moments.length).toBeLessThanOrEqual(3);
    for (const moment of moments) {
      expect(moment.startSec).toBeGreaterThanOrEqual(5400);
      expect(moment.endSec).toBeLessThanOrEqual(6000);
      expect(moment.transcript.length).toBeGreaterThan(0);
    }
  });

  it('keeps only well-formed stored moments', () => {
    expect(parseDraftMoments(null)).toEqual([]);
    expect(parseDraftMoments('not json')).toEqual([]);
    expect(parseDraftMoments(JSON.stringify([{ startSec: 1, endSec: 2, transcript: 'ok' }, { startSec: 5, endSec: 3, transcript: 'bad' }, { x: 1 }])))
      .toEqual([{ startSec: 1, endSec: 2, transcript: 'ok' }]);
  });
});

describe('Speed: captions reuse the words timed during analysis', () => {
  const speech = [
    { startSec: 98, endSec: 101, text: 'before it. And then', words: [
      { startSec: 98, endSec: 99, text: 'before' }, { startSec: 99, endSec: 99.4, text: 'it.' },
      { startSec: 100.2, endSec: 100.6, text: 'And' }, { startSec: 100.6, endSec: 101, text: 'then' }] },
    { startSec: 101.5, endSec: 103, text: 'it exploded!', words: [
      { startSec: 101.5, endSec: 102, text: 'it' }, { startSec: 102, endSec: 103, text: 'exploded!' }] },
    { startSec: 140, endSec: 141, text: 'later', words: [{ startSec: 140, endSec: 141, text: 'later' }] },
  ];

  it('moves the words onto the clip and cuts them at its edges', () => {
    const cues = clipSpeechCues(speech, 100, 130);
    expect(cues.map((cue) => cue.text)).toEqual(['And then', 'it exploded!']);
    expect(cues[0]).toMatchObject({ startSec: 0.2, endSec: 1, words: [{ startSec: 0.2 }, { endSec: 1 }] });
    expect(cues[1]).toMatchObject({ startSec: 1.5, endSec: 3 });
  });

  it('reuses the words of the moment a clip is cut from, also after its edges moved a little', () => {
    const moment = { startSec: 100, endSec: 130, speech, speechModel: 'base.bin', speechSpan: { startSec: 81, endSec: 149 } };
    const model = '/opt/clip-models/base.bin';
    expect(savedClipWords([moment], 100, 130, model)!.map((cue) => cue.text)).toEqual(['And then', 'it exploded!']);
    expect(savedClipWords([moment], 97, 145, model)!.map((cue) => cue.text)).toEqual(['before it. And then', 'it exploded!', 'later']);
    // Outside what was heard, by another model, or with nobody speaking: the render hears the clip itself.
    expect(savedClipWords([moment], 75, 130, model)).toBeNull();
    expect(savedClipWords([moment], 100, 160, model)).toBeNull();
    expect(savedClipWords([{ ...moment, speechModel: 'hosted' }], 100, 130, model)).toBeNull();
    expect(savedClipWords([moment], 110, 130, model)).toBeNull();
    expect(savedClipWords([{ startSec: 100, endSec: 130 }], 100, 130, model)).toBeNull();
    // Analyses stored before the span was kept hold the words of the moment itself only.
    const { speechSpan: _span, ...older } = moment;
    expect(savedClipWords([older], 100, 130, model)).toHaveLength(2);
    expect(savedClipWords([older], 97, 130, model)).toBeNull();
  });

  it('counts only words the audio held whole, and moves that stretch with the recording', () => {
    expect(wholeWordsSpan(0, 60, 600)).toEqual({ startSec: 0, endSec: 59 });
    expect(wholeWordsSpan(80, 600, 600)).toEqual({ startSec: 81, endSec: 600 });
    const empty = { durationSec: 600, cues: [], beats: [], peaks: [], scenes: [], pauses: [] };
    const { highlights } = shiftManifestToRecording(empty, [{ startSec: 100, endSec: 130, speech, speechSpan: { startSec: 81, endSec: 149 } }], 3600, 7200);
    expect(highlights[0]).toMatchObject({ startSec: 3700, speechSpan: { startSec: 3681, endSec: 3749 } });
    expect(savedClipWords([{ ...highlights[0]!, speechModel: 'base.bin' }], 3700, 3730, 'base.bin')!.map((cue) => cue.text)).toEqual(['And then', 'it exploded!']);
  });

  it('uses the same cache key the render reads', () => {
    expect(clipCaptionCacheKey('https://www.youtube.com/watch?v=x', 100.25, 130.5, '/opt/clip-models/base.bin', null))
      .toMatch(/captions\/v1-100250-130500-base\.bin-auto-v2\.json$/);
  });
});

describe('Next-stream retention: measures', () => {
  const day = 86_400_000;
  const now = new Date('2026-12-31T00:00:00Z');
  const ago = (days: number) => new Date(now.getTime() - days * day);

  it('computes activation, first use, next-stream and week-four retention by variant', () => {
    const report = computeRetention({
      now,
      workspaces: [
        { id: 'a', createdAt: ago(40), members: 1, variant: 'replay' },
        { id: 'b', createdAt: ago(40), members: 3, variant: 'replay' },
        { id: 'c', createdAt: ago(40), members: 1, variant: 'channel' },
        { id: 'young', createdAt: new Date(now.getTime() - 3_600_000), members: 1, variant: 'replay' },
      ],
      plays: [{ workspaceId: 'a', at: new Date(ago(40).getTime() + 3_600_000) }, { workspaceId: 'c', at: ago(30) }],
      submissions: [{ workspaceId: 'a', at: ago(40), firstClipReadyAt: new Date(ago(40).getTime() + 12 * 60_000) }],
      uses: [
        { workspaceId: 'a', at: ago(38), kind: 'DOWNLOAD', sourceVideoId: 'r1' },
        { workspaceId: 'a', at: ago(15), kind: 'REVIEW', sourceVideoId: 'r2' },
      ],
      monitoring: [{ workspaceId: 'a', at: ago(39) }],
      watchedRecordings: [{ workspaceId: 'a', id: 'r2', detectedAt: ago(16), clips: 4 }],
    });
    const replay = report.find((r) => r.variant === 'replay')!;
    expect(replay).toMatchObject({
      signups: 2, activated: 1, activationRate: 0.5, firstClipUsed: 1, firstClipUsedRate: 1,
      monitoringOptIn: 1, nextStreamEligible: 1, nextStreamRetained: 1, nextStreamRate: 1,
    });
    expect(replay.minutesToPreview).toEqual({ median: 12, p90: 12, samples: 1 });
    expect(replay.weekFour).toEqual([
      { cohort: cohortWeek(ago(40)), segment: 'CREATOR', eligible: 1, retained: 1, rate: 1 },
      { cohort: cohortWeek(ago(40)), segment: 'TEAM', eligible: 1, retained: 0, rate: 0 },
    ]);
    // A play ten days after signing up is not day-one activation.
    expect(report.find((r) => r.variant === 'channel')).toMatchObject({ signups: 1, activated: 0, activationRate: 0 });
  });

  it('has stable helpers', () => {
    // Notification text is cut between whole characters, so an emoji is never split in two.
    const title = `${'a'.repeat(118)}\u{1F534}\u{1F4B0} more`;
    expect(short(title)).toBe(`${'a'.repeat(118)}\u{1F534}…`);
    expect(short('half \uD83D')).toBe('half ');
    expect(percentile([10, 1, 5, 7, 3], 0.5)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9.1);
    expect(percentile([], 0.5)).toBeNull();
    expect(cohortWeek(new Date('2026-11-28T15:00:00Z'))).toBe('2026-11-23');
    expect(onboardingVariant('w1', 'channel')).toBe('channel');
    // Replay-first for every new workspace unless the split is switched back on.
    for (const id of ['w1', 'w2', 'w3', 'w4', 'w5', 'w6']) expect(onboardingVariant(id, undefined)).toBe('replay');
    const split = new Set(['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8'].map((id) => onboardingVariant(id, 'split')));
    expect(split).toEqual(new Set(['replay', 'channel']));
  });
});

const DB_PATH = join(process.cwd(), 'data', 'test-next-stream.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

describe('Next-stream retention: first run through the API', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  const lookups: RecordingLink[] = [];
  const info = (link: RecordingLink, durationSec: number): RecordingInfo => ({
    platform: link.platform, externalVideoId: `v${link.videoUrl.split('/').pop()}`, videoUrl: link.videoUrl, title: 'Ranked grind',
    durationSec, thumbnailUrl: null, publishedAt: new Date('2026-11-27T20:00:00Z'), live: false,
    channel: { handle: 'streamer', displayName: 'Streamer', channelUrl: 'https://www.twitch.tv/streamer' },
  });

  beforeAll(async () => {
    rmSync(DB_PATH, { force: true });
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
    const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    prisma = prismaClientFor(DB_URL);
    await prisma.$connect();
    app = buildServer(prisma, {
      lookupRecording: async (link) => {
        lookups.push(link);
        return info(link, link.videoUrl.endsWith('1111111111') ? 4 * 3600 : 5400);
      },
    });
    await app.ready();
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'First Run', email: 'first@run.test', password: 'Password123', workspaceName: 'First Run', termsAccepted: true,
    } });
    workspaceId = reg.json().data.workspace.id;
    owner = { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': workspaceId };
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('assigns one onboarding variant and keeps it', async () => {
    const first = await app.inject({ method: 'GET', url: '/api/v1/onboarding/variant', headers: owner });
    const again = await app.inject({ method: 'GET', url: '/api/v1/onboarding/variant', headers: owner });
    expect(['replay', 'channel']).toContain(first.json().data.variant);
    expect(again.json().data.variant).toBe(first.json().data.variant);
    expect(await prisma.conversionEvent.count({ where: { workspaceId, eventName: 'ONBOARDING_ASSIGNED' } })).toBe(1);
  });

  it('asks for a part of a replay longer than Free allows, then clips that part', async () => {
    const url = 'https://www.twitch.tv/videos/1111111111';
    const preview = await app.inject({ method: 'POST', url: '/api/v1/replays/preview', headers: owner, payload: { url } });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().data).toMatchObject({ durationSec: 14400, maxSegmentSec: 3600, suggestedSegment: { startSec: 0, endSec: 3600 } });
    // Free makes at most its clips per recording in one run, so the preview can say how many clips it uses.
    expect(preview.json().data.clipsPerRun).toBe(3);

    // A language that is not a whisper code is refused before anything is made.
    const badLanguage = await app.inject({ method: 'POST', url: '/api/v1/replays', headers: owner, payload: { url, rightsConfirmed: true, spokenLanguage: 'English', segment: { startSec: 1800, endSec: 5400 } } });
    expect(badLanguage.statusCode).toBe(400);

    // An explicit refusal of the rights statement stops the start; the answer is kept in the audit log.
    const refused = await app.inject({ method: 'POST', url: '/api/v1/replays', headers: owner, payload: { url, rightsConfirmed: false, segment: { startSec: 1800, endSec: 5400 } } });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().errorCode).toBe('RIGHTS_REQUIRED');

    const whole = await app.inject({ method: 'POST', url: '/api/v1/replays', headers: owner, payload: { url, rightsConfirmed: true } });
    expect(whole.statusCode).toBe(422);
    expect(whole.json().errorCode).toBe('NEEDS_SEGMENT');

    const part = await app.inject({ method: 'POST', url: '/api/v1/replays', headers: owner, payload: { url, rightsConfirmed: true, spokenLanguage: 'hi', segment: { startSec: 1800, endSec: 5400 } } });
    expect(part.statusCode).toBe(202);
    const { videoId, creatorId, newCreator } = part.json().data;
    // The language picked for this run is kept on the video; the creator's setting is not changed.
    expect((await prisma.channelVideo.findUniqueOrThrow({ where: { id: videoId } })).spokenLanguage).toBe('hi');
    const confirmed = await prisma.auditLog.findFirst({ where: { action: 'RIGHTS_CONFIRMED', entityId: videoId } });
    expect(JSON.parse(String(confirmed?.details))).toMatchObject({ version: 1, answer: 'CONFIRMED', url });
    expect(newCreator).toBe(true);
    const video = await prisma.channelVideo.findUniqueOrThrow({ where: { id: videoId } });
    expect(video).toMatchObject({ detectionStatus: 'DETECTED', detectionSource: 'PASTED_REPLAY', segmentStartSec: 1800, segmentEndSec: 5400 });
    // The channel is tagged but not watched for new broadcasts until the creator asks.
    expect(await prisma.creatorAccount.findUniqueOrThrow({ where: { id: creatorId } })).toMatchObject({ watchNewRecordings: false, autoMonitorEnabled: true });
    // The preview's lookup was reused.
    expect(lookups.filter((l) => l.videoUrl === url)).toHaveLength(1);

    await prisma.channelVideo.update({ where: { id: videoId }, data: { draftMomentsJson: JSON.stringify([{ startSec: 2000, endSec: 2030, transcript: 'a moment' }]) } });
    const status = await app.inject({ method: 'GET', url: `/api/v1/replays/${videoId}`, headers: owner });
    expect(status.json().data).toMatchObject({ video: { segment: { startSec: 1800, endSec: 5400 } }, creator: { watchNewRecordings: false }, clips: [], firstReadyClipId: null });
    // Until clips exist, the moments picked from captions are shown, with no embed for a Twitch id this test made up.
    expect(status.json().data.draftMoments).toEqual([{ startSec: 2000, endSec: 2030, transcript: 'a moment' }]);
    expect(status.json().data.embed).toEqual({ kind: 'TWITCH', id: '1111111111' });
  });

  it('refuses channel links with a plain reason', async () => {
    const channel = await app.inject({ method: 'POST', url: '/api/v1/replays/preview', headers: owner, payload: { url: 'twitch.tv/streamer' } });
    expect(channel.statusCode).toBe(400);
    expect(channel.json().error).toContain('one replay');
  });

  it('keeps the style picked for one run on that recording, and refuses styles it does not offer', async () => {
    // A style Free does not have.
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'STARTER' } });
    const url = 'https://www.twitch.tv/videos/1111111111';
    const missing = await app.inject({ method: 'POST', url: '/api/v1/replays', headers: owner,
      payload: { url, rightsConfirmed: true, style: { editingStyleId: 'missing-style' } } });
    expect(missing.statusCode).toBe(400);
    const bad = await app.inject({ method: 'POST', url: '/api/v1/replays', headers: owner,
      payload: { url, rightsConfirmed: true, segment: { startSec: 0, endSec: 7200 }, style: { layout: 'SIDEWAYS' } } });
    expect(bad.statusCode).toBe(400);
    const res = await app.inject({ method: 'POST', url: '/api/v1/replays', headers: owner, payload: {
      url, rightsConfirmed: true, segment: { startSec: 0, endSec: 7200 }, style: { editingStyleId: 'builtin:studio-context', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', enableSfx: false },
    } });
    expect(res.statusCode).toBe(202);
    const video = await prisma.channelVideo.findUniqueOrThrow({ where: { id: res.json().data.videoId } });
    expect(JSON.parse(video.runStyleJson!)).toEqual({ editingStyleId: 'builtin:studio-context', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', enableSfx: false });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'FREE' } });
  });

  it('offers read-only sample projects from the demo workspace, and nothing else', async () => {
    const demo = await prisma.workspace.create({ data: { name: 'Samples', slug: `samples-${Date.now()}` } });
    const creator = await prisma.creatorAccount.create({ data: {
      workspaceId: demo.id, handle: 'sample', displayName: 'Sample Streamer', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/sample',
    } });
    const video = await prisma.channelVideo.create({ data: {
      workspaceId: demo.id, creatorId: creator.id, externalVideoId: 'v900', title: 'Sample stream', videoUrl: 'https://www.twitch.tv/videos/900',
      durationSec: 3600, detectionSource: 'DEMO_SAMPLE', detectionStatus: 'CLIPPED',
    } });
    const clip = (id: string, executionStatus: string) => prisma.clipJob.create({ data: {
      id, workspaceId: demo.id, creatorId: creator.id, sourceUrl: video.videoUrl, sourceVideoId: video.id, title: `Clip ${id}`,
      startSec: 10, endSec: 40, durationSec: 30, transcript: 'a sample moment', assScript: '', compliancePassed: true, complianceScore: 90,
      complianceReportJson: '{}', layout: 'SPLIT_FACECAM_BOTTOM', captionStyle: 'HIGH_ENERGY', executionStatus,
      outputMp4Path: executionStatus === 'COMPLETED' ? `workspaces/${demo.id}/clips/${id}.mp4` : null,
    } });
    await clip('demo-ready', 'COMPLETED');
    await clip('demo-queued', 'QUEUED');
    const before = process.env['DEMO_WORKSPACE_ID'];
    try {
      delete process.env['DEMO_WORKSPACE_ID'];
      expect((await app.inject({ method: 'GET', url: '/api/v1/demo/projects', headers: owner })).json().data).toEqual([]);

      process.env['DEMO_WORKSPACE_ID'] = demo.id;
      const list = await app.inject({ method: 'GET', url: '/api/v1/demo/projects', headers: owner });
      expect(list.json().data).toEqual([expect.objectContaining({ id: video.id, title: 'Sample stream', creator: 'Sample Streamer', clipCount: 1 })]);
      const one = await app.inject({ method: 'GET', url: `/api/v1/demo/projects/${video.id}`, headers: owner });
      expect(one.statusCode).toBe(200);
      expect(one.json().data.clips.map((c: { id: string }) => c.id)).toEqual(['demo-ready']);
      expect(one.json().data.clips[0]).not.toHaveProperty('outputMp4Path');

      // A recording outside the demo workspace (here, the user's own) is never served as a sample.
      const own = await prisma.channelVideo.findFirstOrThrow({ where: { workspaceId } });
      expect((await app.inject({ method: 'GET', url: `/api/v1/demo/projects/${own.id}`, headers: owner })).statusCode).toBe(404);
      // The sample routes only read.
      expect((await app.inject({ method: 'POST', url: `/api/v1/demo/projects/${video.id}`, headers: owner })).statusCode).toBe(404);
    } finally {
      if (before === undefined) delete process.env['DEMO_WORKSPACE_ID']; else process.env['DEMO_WORKSPACE_ID'] = before;
    }
  });

  it('switches on "Auto-clip my next stream" from now, after the replay already pasted', async () => {
    // Free does not watch channels: the switch answers with the plan that does.
    const refusedFor = await prisma.creatorAccount.findFirstOrThrow({ where: { workspaceId } });
    const refused = await app.inject({ method: 'POST', url: `/api/v1/creators/${refusedFor.id}/watch`, headers: owner, payload: { enabled: true } });
    expect(refused.statusCode).toBe(402);
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'STARTER' } });
    const creator = await prisma.creatorAccount.findFirstOrThrow({ where: { workspaceId } });
    const res = await app.inject({ method: 'POST', url: `/api/v1/creators/${creator.id}/watch`, headers: owner, payload: { enabled: true } });
    expect(res.json().data.watchNewRecordings).toBe(true);
    const after = await prisma.creatorAccount.findUniqueOrThrow({ where: { id: creator.id } });
    expect(after.watchStartedAt).not.toBeNull();
    // No cursor from the pasted replay (it may be years old): the next scan sets the baseline.
    expect(after.discoveryCursor).toBeNull();
    expect(await prisma.conversionEvent.count({ where: { workspaceId, eventName: 'MONITORING_ENABLED' } })).toBe(1);

    // Listings without real dates (stamped "now") must not queue the back catalogue: the first scan clips nothing.
    const listed = (ids: string[]) => ids.map((id) => ({
      externalVideoId: id, title: id, videoUrl: `https://www.twitch.tv/videos/${id.slice(1)}`, publishedAt: new Date(), streamStatus: 'REPLAY' as const,
    }));
    let listing = listed(['v3000000003', 'v3000000002', 'v3000000001']);
    await scanWorkspaceChannels({ prisma, workspaceId, creatorId: creator.id, discoverReplays: async () => listing });
    const firstScan = await prisma.channelVideo.findMany({ where: { creatorId: creator.id, externalVideoId: { in: ['v3000000001', 'v3000000002', 'v3000000003'] } } });
    expect(firstScan.map((video) => video.detectionStatus)).toEqual(['SKIPPED', 'SKIPPED', 'SKIPPED']);
    expect((await prisma.creatorAccount.findUniqueOrThrow({ where: { id: creator.id } })).discoveryCursor).toBe('v3000000003');

    // A broadcast after that is clipped.
    listing = listed(['v3000000004']);
    await scanWorkspaceChannels({ prisma, workspaceId, creatorId: creator.id, discoverReplays: async () => listing });
    expect((await prisma.channelVideo.findFirstOrThrow({ where: { creatorId: creator.id, externalVideoId: 'v3000000004' } })).detectionStatus).toBe('DETECTED');
    await prisma.channelVideo.deleteMany({ where: { creatorId: creator.id, externalVideoId: { startsWith: 'v3' } } });
  });

  it('skips a watched channel\'s Shorts unless "Clip Shorts" is on, and shows skipped ones as skipped in admin', async () => {
    const creator = await prisma.creatorAccount.findFirstOrThrow({ where: { workspaceId } });
    await prisma.creatorAccount.update({ where: { id: creator.id }, data: { watchNewRecordings: true, watchStartedAt: new Date(Date.now() - 60_000), discoveryCursor: 'v4000000000' } });
    const short = (id: string) => [{
      externalVideoId: id, title: id, videoUrl: `https://www.twitch.tv/videos/${id.slice(1)}`, publishedAt: new Date(), streamStatus: 'REPLAY' as const, durationSec: 45,
    }];
    const statusOf = async (id: string) => prisma.channelVideo.findFirstOrThrow({ where: { creatorId: creator.id, externalVideoId: id } });

    await scanWorkspaceChannels({ prisma, workspaceId, creatorId: creator.id, discoverReplays: async () => short('v4000000001') });
    const skipped = await statusOf('v4000000001');
    expect(skipped.detectionStatus).toBe('SKIPPED');
    // Admin lists it as skipped on purpose, not failed, and offers no retry.
    const listed = (await listJobs(prisma, { kind: 'ANALYSIS' })).jobs.find((job) => job.id === skipped.id);
    expect(listed).toMatchObject({ state: 'DONE', progress: 'Skipped: already a Short', canRetry: false, error: null });

    const res = await app.inject({ method: 'PATCH', url: `/api/v1/creators/${creator.id}`, headers: owner, payload: { clipShorts: true } });
    expect(res.statusCode).toBe(200);
    await scanWorkspaceChannels({ prisma, workspaceId, creatorId: creator.id, discoverReplays: async () => short('v4000000002') });
    expect((await statusOf('v4000000002')).detectionStatus).toBe('DETECTED');

    await prisma.creatorAccount.update({ where: { id: creator.id }, data: { clipShorts: false } });
    await prisma.channelVideo.deleteMany({ where: { creatorId: creator.id, externalVideoId: { startsWith: 'v4' } } });
  });

  it('counts plays once per clip and every download, and sends one alert per recording', async () => {
    const video = await prisma.channelVideo.findFirstOrThrow({ where: { workspaceId } });
    const creator = await prisma.creatorAccount.findFirstOrThrow({ where: { workspaceId } });
    const make = (id: string, startSec: number) => prisma.clipJob.create({ data: {
      id, workspaceId, creatorId: creator.id, sourceUrl: video.videoUrl, title: `Moment ${id}`, startSec, endSec: startSec + 30, durationSec: 30,
      transcript: 'a moment', assScript: '', compliancePassed: true, complianceScore: 90, complianceReportJson: '{}', layout: 'SPLIT_FACECAM_BOTTOM', captionStyle: 'BOLD_POP', sourceVideoId: video.id,
      executionStatus: 'COMPLETED', approvalStatus: 'AWAITING_APPROVAL',
    } });
    await make('clip-one', 2000);
    await make('clip-two', 3000);
    await prisma.channelVideo.update({ where: { id: video.id }, data: { firstClipReadyAt: new Date() } });

    const play = () => app.inject({ method: 'POST', url: '/api/v1/clips/clip-one/events', headers: owner, payload: { kind: 'PLAYED' } });
    expect((await play()).json().data.recorded).toBe(true);
    expect((await play()).json().data.recorded).toBe(false);
    for (let i = 0; i < 2; i++) {
      await app.inject({ method: 'POST', url: '/api/v1/clips/clip-one/events', headers: owner, payload: { kind: 'DOWNLOADED' } });
    }
    expect(await prisma.conversionEvent.count({ where: { workspaceId, eventName: 'CLIP_DOWNLOADED' } })).toBe(2);

    await recordEvents(prisma, await collectEvents(prisma));
    const alerts = await prisma.notification.findMany({ where: { workspaceId, kind: 'CLIP_NEEDS_REVIEW' } });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ link: `/replays/${video.id}`, title: '2 clips from your recording are ready' });
    // A later pass does not announce the same clips one by one.
    await recordEvents(prisma, await collectEvents(prisma));
    expect(await prisma.notification.count({ where: { workspaceId, kind: 'CLIP_NEEDS_REVIEW' } })).toBe(1);

    // A broadcast clipped while live gets one summary once its replay is clipped too.
    await prisma.channelVideo.update({ where: { id: video.id }, data: {
      liveClipping: true, liveStartedAt: new Date(), detectionStatus: 'CLIPPED', durationSec: 2 * 3600 + 15 * 60,
    } });
    await recordEvents(prisma, await collectEvents(prisma));
    await recordEvents(prisma, await collectEvents(prisma));
    const summaries = await prisma.notification.findMany({ where: { workspaceId, title: { startsWith: 'Your stream is wrapped up' } } });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({ link: `/replays/${video.id}`, title: 'Your stream is wrapped up: 2 clips in all' });
    expect(summaries[0]!.body).toContain('(2 h 15 min)');
  });
});
