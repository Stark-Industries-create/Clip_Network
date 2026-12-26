import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import { getS3StorageConfig } from '../integrations/storage.js';
import { NO_SPEECH_ISSUE, produceClipMedia } from '../engines/editing/render-clip.js';
import { editorCaptions } from '../engines/editing/editor-captions.js';
import { createClipVersion, ensureOriginalVersion, parseSpec, renderClipVersion } from '../engines/editing/clip-versions.js';
import {
  buildTemplateAss, buildWordSyncedAss, chooseBrollMoments, editedDuration, keywordsOf, mapTime, parseSilences, planJumpCuts, remapCues, remapShots,
  renderVerticalShortWithSfx, TEMPLATE_ASS_FILE, TRANSITION_SEC, XFADE_NAMES,
} from '@clip-network/clip-engine';
import {
  applyStylePatch, ClipEditsSchema, DEFAULT_EDITING_STYLE_SPEC, evaluateCampaignRules as evaluateCampaign, frameSizeOf, type ClipEdits,
} from '@clip-network/shared';

const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

describe('Editing engine v3: jump cuts, transitions, media, templates, crop', () => {
  it('finds pauses and plans the parts to keep', () => {
    const stderr = [
      '[silencedetect @ 0x1] silence_start: 0', '[silencedetect @ 0x1] silence_end: 0.8 | silence_duration: 0.8',
      '[silencedetect @ 0x1] silence_start: 4.0', '[silencedetect @ 0x1] silence_end: 5.5 | silence_duration: 1.5',
      '[silencedetect @ 0x1] silence_start: 7.0', '[silencedetect @ 0x1] silence_end: 7.3 | silence_duration: 0.3',
      '[silencedetect @ 0x1] silence_start: 9.4',
    ].join('\n');
    const silences = parseSilences(stderr, 10);
    expect(silences).toEqual([{ startSec: 0, endSec: 0.8 }, { startSec: 4, endSec: 5.5 }, { startSec: 7, endSec: 7.3 }, { startSec: 9.4, endSec: 10 }]);
    // Lead-in trimmed, the 1.5 s pause cut (with padding), the short pause kept, the tail trimmed.
    const parts = planJumpCuts(silences, 10);
    expect(parts).toEqual([{ startSec: 0.68, endSec: 4.12 }, { startSec: 5.38, endSec: 9.52 }]);
    expect(editedDuration(parts)).toBeCloseTo(7.58);
    // Nothing worth cutting: the whole clip.
    expect(planJumpCuts([{ startSec: 3, endSec: 3.4 }], 10)).toEqual([{ startSec: 0, endSec: 10 }]);
  });

  it('moves captions, close-ups and effects onto the cut timeline, with transition overlap', () => {
    const parts = [{ startSec: 0, endSec: 4 }, { startSec: 6, endSec: 10 }];
    expect(mapTime(2, parts)).toBe(2);
    expect(mapTime(7, parts)).toBe(5);
    expect(mapTime(5, parts)).toBeNull();
    expect(mapTime(5, parts, 0, 'next')).toBe(4);
    expect(mapTime(5, parts, 0, 'previous')).toBe(4);
    // A 0.3 s cross-fade pulls the second part 0.3 s earlier.
    expect(mapTime(7, parts, 0.3)).toBeCloseTo(4.7);
    expect(editedDuration(parts, 0.3)).toBeCloseTo(7.7);
    const cues = remapCues([
      { startSec: 1, endSec: 3, text: 'first' }, { startSec: 4.5, endSec: 5.5, text: 'inside the pause' }, { startSec: 6.5, endSec: 8, text: 'second' },
    ], parts);
    expect(cues.map((cue) => [cue.text, cue.startSec, cue.endSec])).toEqual([['first', 1, 3], ['second', 4.5, 6]]);
    const shots = remapShots([{ start: 0, end: 10, center: 0.4, path: [[1, 0.4], [5, 0.5], [8, 0.6]] as [number, number][] }], parts);
    expect(shots).toEqual([{ start: 0, end: 8, center: 0.4, path: [[0, 0.4], [1, 0.4], [4, 0.475], [4.001, 0.533], [6, 0.6], [8, 0.6]] }]);
    // The face moved while the removed pause ran: the frame is there with the cut (halfway through a blend), not later.
    const blended = remapShots([{ start: 0, end: 10, center: 0.4, path: [[1, 0.4], [4, 0.4], [6, 0.7]] as [number, number][] }], parts, 0.2);
    expect(blended[0]!.path).toEqual([[0, 0.4], [1, 0.4], [3.9, 0.4], [3.901, 0.7], [7.8, 0.7]]);
  });

  it('picks cutaway moments and builds safe template graphics', () => {
    expect(keywordsOf("The rocket's engines roared, and we really launched!")).toEqual(["rocket's", 'engines', 'roared', 'launched']);
    const cues = [
      { startSec: 0.5, endSec: 3, text: 'Welcome back everyone' },
      { startSec: 4, endSec: 7, text: 'The rocket engines fired over the ocean' },
      { startSec: 8, endSec: 11, text: 'yeah so um okay' },
      { startSec: 12, endSec: 15, text: 'Then the crowd cheered at the stadium' },
      { startSec: 16, endSec: 19.5, text: 'Final words here' },
    ];
    const moments = chooseBrollMoments(cues, 20, 2, ['stadium']);
    expect(moments.map((moment) => moment.atSec)).toEqual([4.3, 12.3]);
    expect(moments[1]!.keywords).toContain('stadium');
    const ass = buildTemplateAss({ hookTitle: true, lowerThird: true, endCard: 'Follow {for} more\\N' },
      { title: 'The {\\b1}launch', creatorName: 'NASA', durationSec: 20 })!;
    expect(ass.match(/^Dialogue:/gm)).toHaveLength(3);
    // People's text cannot inject ASS override tags.
    expect(ass).toContain('}The b1launch');
    expect(ass).toContain('}Follow for moreN');
    expect(buildTemplateAss({ hookTitle: false, lowerThird: false, endCard: null }, { title: 'x', creatorName: 'y', durationSec: 20 })).toBeNull();
  });

  it('keeps old styles valid and checks the new settings', () => {
    const spec = applyStylePatch(DEFAULT_EDITING_STYLE_SPEC, {
      motion: { removePauses: true, transition: 'FADE', broll: 2 }, audio: { musicTrackId: 'm1', musicVolumeDb: -20, duckMusic: true },
      templates: { hookTitle: true },
    });
    expect(spec.templates).toEqual({ hookTitle: true, lowerThird: false, endCard: null });
    expect(spec.motion).toMatchObject({ removePauses: true, transition: 'FADE', broll: 2 });
    expect(ClipEditsSchema.safeParse({ crop: { x: 0.1, y: 0, width: 0.5, height: 1 } }).success).toBe(true);
    expect(ClipEditsSchema.safeParse({ crop: { x: 0.7, y: 0, width: 0.5, height: 1 } }).success).toBe(false);
    expect(ClipEditsSchema.safeParse({ crop: { x: 0, y: 0, width: 0.1, height: 1 } }).success).toBe(false);
  });

  it('checks logos the vision model saw against campaign rules', () => {
    const rules = [
      { id: 'r1', type: 'LOGO_FORBIDDEN' as const, config: { scope: 'IN_FOOTAGE' }, severity: 'BLOCK' as const, enabled: true },
      { id: 'r2', type: 'LOGO_REQUIRED' as const, config: { logo: 'Acme' }, severity: 'REVIEW' as const, enabled: true },
    ];
    const facts = { title: 't', transcript: 'x', hashtags: [], durationSec: 30, addsLogos: false };
    const unchecked = evaluateCampaign(rules, facts, []);
    expect(unchecked.checks.map((check) => check.outcome)).toEqual(['REVIEW', 'REVIEW']);
    const clean = evaluateCampaign(rules, { ...facts, footageLogos: [] }, []);
    expect(clean.checks[0]!.outcome).toBe('PASS');
    const seen = evaluateCampaign(rules, { ...facts, footageLogos: [{ name: 'Acme', atSec: 12 }] }, []);
    expect(seen.checks[0]).toMatchObject({ outcome: 'FAIL', evidence: [{ text: 'Acme', atSec: 12 }] });
    expect(seen.checks[1]!.outcome).toBe('PASS');
  });

  describe.skipIf(!hasFfmpeg)('renders with FFmpeg', () => {
    const directory = mkdtempSync(join(tmpdir(), 'clip-network-v3-'));
    afterAll(() => rmSync(directory, { recursive: true, force: true }));

    it('cuts with a cross-fade, crops, mixes ducked music and a recorded effect, overlays B-roll and templates', async () => {
      const ff = (...args: string[]) => execFileSync('ffmpeg', ['-y', '-v', 'error', ...args], { cwd: directory });
      ff('-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=8', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=8',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', 'source.mp4');
      ff('-f', 'lavfi', '-i', 'sine=frequency=660:duration=3', '-c:a', 'aac', 'music.m4a');
      ff('-f', 'lavfi', '-i', 'anoisesrc=duration=0.4', 'whoosh.wav');
      ff('-f', 'lavfi', '-i', 'color=c=red:size=720x1280:rate=30:duration=4', '-c:v', 'libx264', '-preset', 'ultrafast', 'broll0.mp4');
      writeFileSync(join(directory, TEMPLATE_ASS_FILE), buildTemplateAss({ hookTitle: true, lowerThird: true, endCard: 'Follow' },
        { title: 'Launch', creatorName: 'NASA', durationSec: 7.4 })!);
      const parts = [{ startSec: 0, endSec: 3 }, { startSec: 4, endSec: 8 }];
      const fade = TRANSITION_SEC.FADE;
      const result = await renderVerticalShortWithSfx({
        sourceVideoPath: join(directory, 'source.mp4'), outputMp4Path: join(directory, 'out.mp4'), segments: parts,
        cues: [{ startSec: 0.2, endSec: 2.5, text: 'Cut and faded' }], layout: 'CENTER_CROP_9_16', captionStyle: 'HIGH_ENERGY',
        enableSfx: true, sfxCues: [{ preset: 'WHOOSH', atSec: 2.7 }, { preset: 'POP', atSec: 0.1 }],
        crop: { x: 0.25, y: 0, width: 0.5, height: 1 }, transition: { xfade: XFADE_NAMES.FADE, durationSec: fade },
        music: { file: 'music.m4a', volumeDb: -18, duck: true }, sfxSamples: { WHOOSH: 'whoosh.wav' },
        brolls: [{ file: 'broll0.mp4', atSec: 4, durationSec: 2 }], overlayAssFile: TEMPLATE_ASS_FILE,
      });
      expect(result.durationSec).toBeCloseTo(editedDuration(parts, fade), 1);
      expect(result.sfxAppliedCount).toBe(2);
      // The cutaway is on screen at 5 s: the frame is red.
      const stats = execFileSync('ffmpeg', ['-v', 'error', '-ss', '5', '-i', 'out.mp4', '-frames:v', '1', '-vf', 'crop=200:200:440:1400,signalstats,metadata=print:file=-',
        '-f', 'null', '-'], { cwd: directory, encoding: 'utf8' });
      expect(Number(/signalstats\.VAVG=([\d.]+)/.exec(stats)?.[1])).toBeGreaterThan(200);
      // Unsafe file names never reach the filter graph.
      await expect(renderVerticalShortWithSfx({
        sourceVideoPath: join(directory, 'source.mp4'), outputMp4Path: join(directory, 'bad.mp4'), segments: [{ startSec: 0, endSec: 2 }],
        cues: [], layout: 'CENTER_CROP_9_16', captionStyle: 'HIGH_ENERGY', enableSfx: false,
        music: { file: "x';movie=/etc/passwd", volumeDb: -18, duck: false },
      })).rejects.toThrow('Unsafe media file name');
    }, 180_000);
  });

  describe.skipIf(!hasFfmpeg)('through the clip renderer', () => {
    const DB_PATH = join(process.cwd(), 'data', 'test-editing-v3.db');
    const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
    const directory = mkdtempSync(join(tmpdir(), 'clip-network-v3-render-'));
    const media = mkdtempSync(join(tmpdir(), 'clip-network-v3-media-'));
    let prisma: PrismaClient;
    afterAll(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await prisma?.$disconnect();
      rmSync(DB_PATH, { force: true });
      rmSync(directory, { recursive: true, force: true });
      rmSync(media, { recursive: true, force: true });
    });

    it('removes a pause with a cross-fade, adds library music and template graphics, and stores the shorter length', async () => {
      const ff = (...args: string[]) => execFileSync('ffmpeg', ['-y', '-v', 'error', ...args], { cwd: media });
      // Speech-like tone for 3 s, two seconds of silence, tone again.
      ff('-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=8', '-f', 'lavfi', '-i', "aevalsrc='if(between(t,3,5),0,0.5*sin(2*PI*300*t))':d=8:s=48000",
        '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', 'source.mp4');
      ff('-f', 'lavfi', '-i', 'sine=frequency=660:duration=4', '-c:a', 'libmp3lame', 'music.mp3');
      vi.stubEnv('S3_ENDPOINT', 'https://storage.example');
      vi.stubEnv('S3_BUCKET', 'media');
      vi.stubEnv('S3_ACCESS_KEY_ID', 'k');
      vi.stubEnv('S3_SECRET_ACCESS_KEY', 's');
      const stored: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (init?.method === 'PUT') { stored.push(url.pathname); return new Response(null, { status: 200 }); }
        const file = url.pathname.endsWith('.mp3') ? 'music.mp3' : 'source.mp4';
        const bytes = readFileSync(join(media, file));
        return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
      }));
      rmSync(DB_PATH, { force: true });
      const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
      const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
      const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema', schema, '--script'],
        { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
      mkdirSync(dirname(DB_PATH), { recursive: true });
      const database = new DatabaseSync(DB_PATH);
      try { database.exec(sql); } finally { database.close(); }
      prisma = prismaClientFor(DB_URL);
      const workspace = await prisma.workspace.create({ data: { name: 'Render Studio', slug: 'render-studio' } });
      const creator = await prisma.creatorAccount.create({ data: {
        workspaceId: workspace.id, handle: 'r', displayName: 'Render Creator', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/r',
      } });
      const track = await prisma.mediaAsset.create({ data: {
        workspaceId: workspace.id, kind: 'MUSIC', name: 'Bed', objectKey: `workspaces/${workspace.id}/media/music/bed.mp3`, contentType: 'audio/mpeg',
        sizeBytes: 1000, licenseNote: 'Ours',
      } });
      const style = applyStylePatch(DEFAULT_EDITING_STYLE_SPEC, {
        motion: { removePauses: true, transition: 'FADE', punchIns: 0 }, audio: { musicTrackId: track.id, sfx: 'OFF' },
        templates: { hookTitle: true, endCard: 'Follow for more' },
      });
      const clip = await prisma.clipJob.create({ data: {
        workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'u', title: 'Pause test', startSec: 0, endSec: 8, durationSec: 8,
        transcript: 'First part of the talk. Second part after the pause.', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL', assScript: '',
        compliancePassed: true, complianceScore: 90, complianceReportJson: '{}', editingStyleId: 'custom', styleJson: JSON.stringify(style),
        executionStatus: 'RUNNING',
      } });
      const result = await produceClipMedia(prisma, clip, getS3StorageConfig()!, directory, { message: '' });
      // About 2 s of silence out (minus padding) and 0.3 s of cross-fade overlap.
      expect(result.durationSec).toBeGreaterThan(5);
      expect(result.durationSec).toBeLessThan(6.5);
      expect(result.notes.some((note) => note.startsWith('Removed 1 pause'))).toBe(true);
      expect(result.footageLogos).toBeNull();
      // Reopen without object storage. A new trim must not inherit the previous cut's audio map.
      expect(result.timing?.sound).toHaveLength(2);
      const rendered = { ...clip, executionStatus: 'COMPLETED' as const, outputMp4Path: result.objectKey, durationSec: result.durationSec };
      const original = await prisma.$transaction(tx => ensureOriginalVersion(tx, rendered, result.timing));
      expect(parseSpec(original)).not.toHaveProperty('timing');
      const preview = await editorCaptions(prisma, null, rendered);
      expect(preview.keptParts).toEqual(result.timing!.parts);
      expect(editedDuration(preview.keptParts!, preview.blendSec)).toBe(result.durationSec);
      const retrimmed = await editorCaptions(prisma, null, rendered, { trim: { startSec: 0, endSec: 6 } });
      expect(retrimmed.keptParts).toBeNull();
      // The closing card needs more than 6 s, so this short clip only gets the title card.
      expect(readFileSync(join(directory, 'templates.ass'), 'utf8')).toContain('}Pause test');
      expect(stored.some((path) => path.endsWith('.mp4'))).toBe(true);
    }, 180_000);

    it('makes a clip nobody is heard speaking in without captions, and asks a person to look at it', async () => {
      // Runs after the test above: same database and source. The recogniser's stored answer for this cut is "no words".
      vi.stubEnv('CLIP_FINAL_CAPTION_MODEL', 'ggml-base.bin');
      vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') return new Response(null, { status: 200 });
        return new URL(String(input)).pathname.includes('/captions/') ? new Response('[]') : new Response(null, { status: 404 });
      }));
      const own = mkdtempSync(join(tmpdir(), 'clip-network-v3-quiet-'));
      try {
        const workspace = await prisma.workspace.findFirstOrThrow();
        const creator = await prisma.creatorAccount.findFirstOrThrow();
        const clip = await prisma.clipJob.create({ data: {
          workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'u', sourceSectionUrl: 'https://www.twitch.tv/videos/1', automationSourceKey: 'test:quiet',
          title: 'A song', startSec: 0, endSec: 6, durationSec: 6, transcript: 'Words from the platform.', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL',
          assScript: '', compliancePassed: true, complianceScore: 90, complianceReportJson: '{}', editingStyleId: 'custom', styleJson: JSON.stringify(DEFAULT_EDITING_STYLE_SPEC),
          contentType: 'CONVERSATION', executionStatus: 'RUNNING',
        } });
        const result = await produceClipMedia(prisma, clip, getS3StorageConfig()!, own, { message: '' },
          { section: { path: join(media, 'source.mp4'), startSec: 0 } });
        expect(result.durationSec).toBeCloseTo(6, 0);
        expect(result.qualityIssue).toBe(NO_SPEECH_ISSUE);
        expect(result.captionUpdate?.transcript).toBe('Words from the platform.');
        expect(result.captionUpdate?.assScript).not.toContain('Dialogue:');
      } finally {
        vi.stubEnv('CLIP_FINAL_CAPTION_MODEL', '');
        rmSync(own, { recursive: true, force: true });
      }
    }, 120_000);

    it("captions a clip of an uploaded file with the words analysis saved, without hearing it again", async () => {
      vi.stubEnv('CLIP_FINAL_CAPTION_MODEL', '/nowhere/ggml-base.bin');
      const words = ['Saved', 'words', 'only.'].map((text, i) => ({ text, startSec: 1 + i * 0.5, endSec: 1.4 + i * 0.5 }));
      const manifest = (language: string) => ({ durationSec: 8, cues: [{ startSec: 1, endSec: 3, text: 'Rough scan.' }], cost: { detectedLanguage: language },
        highlights: [{ startSec: 0, endSec: 6, transcript: 'Rough scan.', cues: [], contentType: 'CONVERSATION', rank: 1, speechModel: 'ggml-base.bin',
          speech: [{ startSec: 1, endSec: 2.4, text: 'Saved words only.', words }], speechSpan: { startSec: 0, endSec: 8 } }] });
      vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') return new Response(null, { status: 200 });
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/transcript.json')) return new Response(JSON.stringify(manifest('en')));
        return path.endsWith('.mp4') ? new Response(readFileSync(join(media, 'source.mp4'))) : new Response(null, { status: 404 });
      }));
      const own = mkdtempSync(join(tmpdir(), 'clip-network-v3-saved-'));
      try {
        const workspace = await prisma.workspace.findFirstOrThrow();
        const creator = await prisma.creatorAccount.findFirstOrThrow();
        const video = await prisma.channelVideo.create({ data: {
          workspaceId: workspace.id, creatorId: creator.id, externalVideoId: 'saved-words', videoUrl: 'u', title: 'Upload', detectionSource: 'UPLOAD',
          analysisCostJson: JSON.stringify({ detectedLanguage: 'en' }),
        } });
        await prisma.transcript.create({ data: { workspaceId: workspace.id, channelVideoId: video.id, objectKey: 'x/transcript.json', source: 'WHISPER', cueCount: 1, durationSec: 8 } });
        const clip = await prisma.clipJob.create({ data: {
          workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'u', automationSourceKey: 'x/source.mp4', sourceVideoId: video.id,
          title: 'Saved', startSec: 0, endSec: 6, durationSec: 6, transcript: 'Rough scan.', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL',
          assScript: '', compliancePassed: true, complianceScore: 90, complianceReportJson: '{}', editingStyleId: 'custom', styleJson: JSON.stringify(DEFAULT_EDITING_STYLE_SPEC),
          contentType: 'CONVERSATION', executionStatus: 'RUNNING',
        } });
        // The model file does not exist: hearing the clip would fail.
        const result = await produceClipMedia(prisma, clip, getS3StorageConfig()!, own, { message: '' });
        expect(result.captionUpdate?.transcript).toBe('Saved words only.');
        expect(existsSync(join(own, 'clip-audio.wav'))).toBe(false);
        // The language was corrected since: the clip is heard again (and fails here, without a model).
        await prisma.channelVideo.update({ where: { id: video.id }, data: { spokenLanguage: 'hi' } });
        await expect(produceClipMedia(prisma, clip, getS3StorageConfig()!, own, { message: '' })).rejects.toThrow();
        expect(existsSync(join(own, 'clip-audio.wav'))).toBe(true);
      } finally {
        vi.stubEnv('CLIP_FINAL_CAPTION_MODEL', '');
        rmSync(own, { recursive: true, force: true });
      }
    }, 120_000);

    it('exports a version in each shape at that size, and keeps the shape for later versions', async () => {
      // Runs after the test above: same database and stored source; uploads are kept so their size can be checked.
      const uploads: Buffer[] = [];
      vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (init?.method === 'PUT') {
          if (url.pathname.endsWith('.mp4')) uploads.push(Buffer.from(await new Response(init.body as ConstructorParameters<typeof Response>[0]).arrayBuffer()));
          return new Response(null, { status: 200 });
        }
        const bytes = readFileSync(join(media, 'source.mp4'));
        return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
      }));
      const workspace = await prisma.workspace.findFirstOrThrow();
      const creator = await prisma.creatorAccount.findFirstOrThrow();
      let clip = await prisma.clipJob.create({ data: {
        workspaceId: workspace.id, creatorId: creator.id, sourceUrl: 'u', title: 'Shapes', startSec: 0, endSec: 3, durationSec: 3,
        transcript: 'Every shape gets its own frame.', layout: 'CENTER_CROP_9_16', captionStyle: 'CLEAN_MINIMAL',
        // Captions as the first render wrote them, for the 9:16 frame: other shapes move them onto their own.
        assScript: buildWordSyncedAss([{ startSec: 0.2, endSec: 2.8, text: 'Every shape gets its own frame.' }], 'CLEAN_MINIMAL'),
        compliancePassed: true, complianceScore: 90, complianceReportJson: '{}', editingStyleId: 'plain', styleJson: null,
        executionStatus: 'COMPLETED',
      } });
      const sizeOf = (bytes: Buffer) => {
        writeFileSync(join(directory, 'upload.mp4'), bytes);
        return execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', 'upload.mp4'],
          { cwd: directory, encoding: 'utf8' }).trim();
      };
      const steps: { edits: ClipEdits; size: string }[] = [
        { edits: { format: 'LANDSCAPE_16_9' }, size: '1920,1080' },
        { edits: { format: 'PORTRAIT_4_5' }, size: '1080,1350' },
        { edits: { format: 'SQUARE_1_1' }, size: '1080,1080' },
        // A later edit that does not touch the shape keeps it.
        { edits: { title: 'Shapes, retitled' }, size: '1080,1080' },
        { edits: { format: 'VERTICAL_9_16' }, size: '1080,1920' },
      ];
      for (const step of steps) {
        const version = await createClipVersion(prisma, { clip, baseVersion: clip.currentVersion, kind: 'EDIT', edits: step.edits });
        await renderClipVersion(prisma, version.id, getS3StorageConfig()!);
        const done = await prisma.clipVersion.findUniqueOrThrow({ where: { id: version.id } });
        expect({ step: step.edits, status: done.renderStatus, error: done.errorMessage }).toEqual({ step: step.edits, status: 'COMPLETED', error: null });
        expect({ step: step.edits, size: sizeOf(uploads.at(-1)!) }).toEqual({ step: step.edits, size: step.size });
        clip = await prisma.clipJob.findUniqueOrThrow({ where: { id: clip.id } });
        expect(JSON.parse(done.editSpecJson).timing.parts).toEqual([{ startSec: 0, endSec: 3 }]);
        expect(done.durationSec).toBe(clip.durationSec);
        // The clip carries the shape of the version it shows, for the grid and players.
        expect(frameSizeOf(clip.outputFormat)).toEqual({ width: Number(step.size.split(',')[0]), height: Number(step.size.split(',')[1]) });
      }
      // 9:16 is the default and is not written into the spec.
      const last = await prisma.clipVersion.findFirstOrThrow({ where: { clipId: clip.id }, orderBy: { version: 'desc' } });
      expect(JSON.parse(last.editSpecJson).format).toBeUndefined();
    }, 240_000);
  });
});
