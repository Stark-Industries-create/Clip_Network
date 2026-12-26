import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../db.js';
import {
  buildLutCube, buildStyledAss, choosePunchIns, colorFilter, LUT_FILE_NAME, punchInFilter, renderVerticalShortWithSfx, symbolFor,
  voiceFilter, type TimedSpeechCue,
} from '@clip-network/clip-engine';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  LUT_IDS, BUILT_IN_EDITING_STYLES, builtInEditingStyle, DEFAULT_EDITING_STYLE_ID, DEFAULT_EDITING_STYLE_SPEC, EditingStyleSpecSchema, HIGHLIGHT_CATEGORIES,
  MATCH_STYLE_ID, matchedStyle, TRANSITIONS, type CaptionLook,
} from '@clip-network/shared';
import { buildServer } from '../server.js';
import { clipForVersion, parseSpec } from '../engines/editing/clip-versions.js';
import { parseModelPlan, planStyle, planWithRules, styleForClip } from '../engines/editing/editing-styles.js';
import { captionAss } from '../engines/editing/render-clip.js';

const cues: TimedSpeechCue[] = [
  { startSec: 0.5, endSec: 2, text: 'This rocket launch was incredible!' },
  { startSec: 2.2, endSec: 4, text: 'We spent 5 million dollars on fuel.' },
  { startSec: 6, endSec: 8, text: 'Is that the fastest flight ever?' },
  { startSec: 12, endSec: 14, text: 'Engineers celebrated the result.' },
];
const look = (changes: Partial<CaptionLook>): CaptionLook => ({ ...DEFAULT_EDITING_STYLE_SPEC.captions, ...changes });
const dialogues = (ass: string) => ass.split('\n').filter((line) => line.startsWith('Dialogue:'));

describe('Styled captions and effects', () => {
  it('turns word highlighting on for timed captions without a style', () => {
    // The automatic final-caption path used to pass highlightWords = false.
    expect(captionAss(cues, null, 'HIGH_ENERGY')).toContain('{\\kf');
  });

  it('draws each animation with ASS tags', () => {
    const karaoke = buildStyledAss(cues, look({ animation: 'KARAOKE' }));
    expect(dialogues(karaoke)).toHaveLength(4);
    expect(karaoke).toContain('{\\kf');
    // Word by word: one event per word, later words hidden.
    const reveal = buildStyledAss(cues.slice(0, 1), look({ animation: 'WORD_BY_WORD', wordsPerLine: 3, lines: 2 }));
    expect(dialogues(reveal)).toHaveLength(5);
    expect(dialogues(reveal)[0]).toContain('{\\alpha&HFF&}');
    expect(dialogues(reveal).at(-1)).not.toContain('{\\alpha&HFF&}');
    const pop = buildStyledAss(cues.slice(0, 1), look({ animation: 'POP' }));
    expect(pop).toContain('\\t(0,120,\\fscx100\\fscy100)');
    expect(buildStyledAss(cues, look({ animation: 'BOUNCE' }))).toContain('\\t(90,200,');
    expect(dialogues(buildStyledAss(cues, look({ enabled: false })))).toHaveLength(0);
  });

  it('places, boxes and highlights captions as the style says', () => {
    const ass = buildStyledAss(cues, look({
      position: 'TOP', background: true, backgroundColor: '#112233', backgroundOpacity: 100, animation: 'NONE',
      keywordHighlight: true, highlightColor: '#FF0000', textColor: '#FFFFFF', emoji: true, uppercase: false,
    }), { keywords: ['rocket'] });
    const style = ass.split('\n').find((line) => line.startsWith('Style: ClipCaption,'))!.split(',');
    expect(style[5]).toBe('&H00332211'); // the box colour (opaque)
    expect(style[15]).toBe('3'); // opaque box
    expect(style[18]).toBe('8'); // top centre
    expect(ass).toContain('{\\c&H0000FF&}rocket'); // a topic word in the highlight colour
    expect(ass).toContain('{\\c&H0000FF&}5'); // numbers too
    expect(ass).toContain('{\\c&HFFFFFF&}This');
    expect(ass).toContain('dollars $');
    expect(symbolFor('fast')).toBe('⚡');
    expect(symbolFor('table')).toBeNull();
  });

  it('builds colour, voice and zoom filters, capped and spaced', () => {
    expect(colorFilter({ profile: 'NONE', intensity: 80 })).toBeNull();
    expect(colorFilter({ profile: 'VIVID', intensity: 0 })).toBeNull();
    expect(colorFilter({ profile: 'MONO', intensity: 100 })).toBe('hue=s=0,eq=contrast=1.12');
    expect(colorFilter({ profile: 'NATURAL', intensity: 50 })).toMatch(/^normalize=.*strength=0\.3,eq=/);
    expect(voiceFilter({ denoise: false, voiceEq: false, compress: false, sfx: 'OFF' })).toBeNull();
    expect(voiceFilter({ denoise: true, voiceEq: false, compress: true, sfx: 'OFF' })).toMatch(/^afftdn=.*,acompressor=/);
    const motion = { punchIns: 4, punchInZoomPct: 115 };
    const punches = choosePunchIns(cues, 16, motion);
    // Never in the first second, at least four seconds apart: the question wins and the sentence 3.8 s before it is skipped.
    expect(punches.map((p) => p.startSec)).toEqual([6, 12]);
    expect(choosePunchIns(cues, 16, { ...motion, punchIns: 1 })).toHaveLength(1);
    expect(choosePunchIns(cues, 16, { ...motion, punchIns: 0 })).toEqual([]);
    expect(punchInFilter([{ startSec: 2.2, endSec: 4 }], 115)).toBe(
      "zoompan=z='if(between(it,2.2,4),1.150,1)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1080x1920:fps=30");
    expect(punchInFilter([], 115)).toBeNull();
  });
});

describe('Edit planner', () => {
  beforeAll(() => {
    delete process.env['HIGHLIGHT_LLM_URL'];
    delete process.env['HIGHLIGHT_LLM_API_KEY'];
    delete process.env['HIGHLIGHT_LLM_MODEL'];
  });

  it('builds colour grade LUTs and applies them in a real render', async () => {
    // Strength 0 is the identity; the file has size cubed rows, red changing fastest.
    const identity = buildLutCube('TEAL_ORANGE', 0, 3).trim().split('\n');
    expect(identity.slice(0, 2)).toEqual(['TITLE "Clip Network TEAL_ORANGE"', 'LUT_3D_SIZE 3']);
    expect(identity.slice(4, 7)).toEqual(['0.00000 0.00000 0.00000', '0.50000 0.00000 0.00000', '1.00000 0.00000 0.00000']);
    expect(identity).toHaveLength(4 + 27);
    for (const id of LUT_IDS) {
      const rows = buildLutCube(id, 100, 5).trim().split('\n').slice(4).map((row) => row.split(' ').map(Number));
      expect(rows).toHaveLength(125);
      expect(rows.flat().every((v) => v >= 0 && v <= 1)).toBe(true);
      expect(rows.some((row, i) => row.some((v, c) => Math.abs(v - [i % 5, Math.floor(i / 5) % 5, Math.floor(i / 25)][c]! / 4) > 0.01))).toBe(true);
    }
    // Noir is black and white.
    const noir = buildLutCube('NOIR', 100, 3).trim().split('\n').slice(4).map((row) => row.split(' '));
    expect(noir.every(([r, g, b]) => r === g && g === b)).toBe(true);
    expect(colorFilter({ profile: 'NONE', intensity: 0, lut: 'NOIR' })).toBe(`lut3d=file=${LUT_FILE_NAME}:interp=tetrahedral`);
    expect(colorFilter({ profile: 'MONO', intensity: 100, lut: 'NOIR', lutStrength: 0 })).toBe('hue=s=0,eq=contrast=1.12');
    expect(colorFilter({ profile: 'WARM', intensity: 50, lut: 'FADED_MATTE' })).toMatch(/^colorbalance=.*,lut3d=file=grade\.cube:interp=tetrahedral$/);
    expect(planWithRules('give it a teal and orange blockbuster grade').patch.color).toEqual({ lut: 'TEAL_ORANGE', lutStrength: 80 });
    // Mixed-type captions: an italic serif key word is an accent, not a serif font for every word.
    const italic = planWithRules('bold captions with italic serif accents').patch.captions!;
    expect(italic.accent).toMatchObject({ font: 'Noto Serif', italic: true });
    expect(italic.font).toBeUndefined();
    expect(planWithRules('use a serif font').patch.captions).toEqual({ font: 'DejaVu Serif' });
    expect(planWithRules('no italic please').patch.captions?.accent).toBeUndefined();
    expect(planWithRules('make the key word glow').patch.captions!.accent).toMatchObject({ glow: true });
    expect(planWithRules('stacked words with one huge key word').patch.captions!.accent).toMatchObject({ ownLine: true, uppercase: true });
    // Display faces from deploy/caption-fonts.
    expect(planWithRules('handwritten captions').patch.captions).toEqual({ font: 'Caveat', bold: false, outlinePx: 0 });
    expect(planWithRules('use a marker font').patch.captions).toMatchObject({ font: 'Permanent Marker', bold: false });
    expect(planWithRules('key word in yellow condensed caps').patch.captions!.accent).toMatchObject({ font: 'Anton', ownLine: true });
    expect(planWithRules('read the transcript').patch.captions?.font).toBeUndefined();
    // Black and white only on the zooms, not the whole clip.
    const mono = planWithRules('black and white punch-ins').patch;
    expect(mono.motion).toMatchObject({ monoPunchIns: true });
    expect(mono.color?.profile).toBeUndefined();
    expect(planWithRules('zooms in black and white').patch.motion).toMatchObject({ monoPunchIns: true });
    expect(planWithRules('make it black and white').patch.color).toMatchObject({ profile: 'MONO' });
    expect(planWithRules('words go from grey to white as he talks').patch.captions).toEqual({ animation: 'REVEAL' });

    let hasFfmpeg = true;
    try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }
    if (!hasFfmpeg) return;
    const directory = mkdtempSync(join(tmpdir(), 'clip-network-lut-'));
    try {
      const source = join(directory, 'source.mp4');
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=2',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', source]);
      writeFileSync(join(directory, LUT_FILE_NAME), buildLutCube('NOIR', 100));
      const output = join(directory, 'graded.mp4');
      const result = await renderVerticalShortWithSfx({
        sourceVideoPath: source, outputMp4Path: output, segments: [{ startSec: 0, endSec: 2 }],
        cues: [{ startSec: 0.2, endSec: 1.5, text: 'Graded in black and white' }], layout: 'CENTER_CROP_9_16',
        captionStyle: 'HIGH_ENERGY', enableSfx: false, videoFilter: colorFilter({ profile: 'NONE', intensity: 0, lut: 'NOIR' }),
      });
      expect(result.durationSec).toBeCloseTo(2, 0);
      // The colourful test picture comes out grey: U and V planes sit at the neutral 128.
      const stats = execFileSync('ffmpeg', ['-v', 'error', '-ss', '1', '-i', output, '-frames:v', '1', '-vf', 'signalstats,metadata=print:file=-',
        '-f', 'null', '-'], { encoding: 'utf8' });
      const uAvg = Number(/signalstats\.UAVG=([\d.]+)/.exec(stats)?.[1]);
      const vAvg = Number(/signalstats\.VAVG=([\d.]+)/.exec(stats)?.[1]);
      expect(Math.abs(uAvg - 128)).toBeLessThan(3);
      expect(Math.abs(vAvg - 128)).toBeLessThan(3);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 120_000);

  it('maps plain instructions to style changes without a model', async () => {
    const { patch, changes } = planWithRules('Bigger captions at the top, warmer colours and no sound effects please');
    expect(patch).toMatchObject({ captions: { sizePx: 74, position: 'TOP' }, color: { profile: 'WARM' }, audio: { sfx: 'OFF' } });
    expect(changes).toEqual(['Bigger captions', 'Captions at the top', 'Warm colours', 'No sound effects']);
    const plan = await planStyle('make it black and white with fewer zooms');
    expect(plan).toMatchObject({ plannedBy: 'RULES', understood: true, spec: { color: { profile: 'MONO' }, motion: { punchIns: 0 } } });
    expect((await planStyle('do something nice')).understood).toBe(false);
  });

  it('accepts only model answers that fit the style schema', () => {
    expect(parseModelPlan(JSON.stringify({ patch: { captions: { sizePx: 80 } }, changes: ['Bigger'] })))
      .toEqual({ patch: { captions: { sizePx: 80 } }, changes: ['Bigger'] });
    expect(parseModelPlan(JSON.stringify({ patch: { captions: { sizePx: 500 } } }))).toBeNull();
    expect(parseModelPlan(JSON.stringify({ patch: { music: 'loud' } }))).toBeNull();
    expect(parseModelPlan('not json')).toBeNull();
  });
});

describe('Editing styles API', () => {
  const DB_PATH = join(process.cwd(), 'data', 'test-editing-styles.db');
  const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let owner: Record<string, string>;
  let workspaceId: string;
  let creatorId: string;

  async function teammate(role: string, email: string) {
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: role, email, password: 'Password123', workspaceName: `${role} home`, termsAccepted: true,
    } });
    await prisma.workspaceMember.create({ data: { workspaceId, userId: reg.json().data.user.id, role } });
    return { authorization: `Bearer ${reg.json().data.token}`, 'x-workspace-id': workspaceId };
  }

  async function readyClip() {
    const res = await app.inject({ method: 'POST', url: '/api/v1/clips/ingest', headers: owner, payload: {
      creatorId, sourceUrl: 'https://www.twitch.tv/videos/77', title: 'Launch day', startSec: 10, endSec: 40,
      transcriptText: 'The rocket lifted off. Everyone cheered loudly!',
    } });
    const id = res.json().data.clip.id as string;
    await prisma.clipJob.update({ where: { id }, data: { outputMp4Path: `clips/${id}/v1.mp4` } });
    return id;
  }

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
    app = buildServer(prisma);
    await app.ready();
    const reg = await app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: {
      name: 'Style Owner', email: 'owner@styles.test', password: 'Password123', workspaceName: 'Style Studio', termsAccepted: true,
    } });
    owner = { authorization: `Bearer ${reg.json().data.token}` };
    workspaceId = reg.json().data.workspace.id;
    // Own styles and every built-in one: more than Free has.
    await prisma.workspace.update({ where: { id: workspaceId }, data: { planTier: 'STARTER' } });
    const creator = await app.inject({ method: 'POST', url: '/api/v1/creators', headers: owner, payload: {
      handle: 'launcher', displayName: 'Launcher', platform: 'TWITCH', channelUrl: 'https://www.twitch.tv/launcher',
    } });
    creatorId = creator.json().data.id;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('lists the built-ins and lets only admins save, default and delete styles', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/v1/editing-styles', headers: owner });
    expect(list.json().data.builtIn).toHaveLength(55);
    expect(list.json().data.builtIn).toContainEqual(expect.objectContaining({ id: 'builtin:studio-context' }));
    expect(list.json().data.builtIn.slice(42, 46).map((style: { id: string }) => style.id)).toEqual([
      'builtin:studio-red', 'builtin:studio-ink', 'builtin:studio-pulse', 'builtin:studio-air',
    ]);
    expect(list.json().data).toMatchObject({ custom: [], defaultStyleId: null });

    const spec = { ...DEFAULT_EDITING_STYLE_SPEC, color: { profile: 'WARM', intensity: 70 } };
    const created = await app.inject({ method: 'POST', url: '/api/v1/editing-styles', headers: owner, payload: { name: 'Studio warm', spec } });
    expect(created.statusCode).toBe(201);
    const styleId = created.json().data.id as string;
    const again = await app.inject({ method: 'POST', url: '/api/v1/editing-styles', headers: owner, payload: { name: 'Studio warm', spec } });
    expect(again.statusCode).toBe(409);
    const bad = await app.inject({ method: 'POST', url: '/api/v1/editing-styles', headers: owner,
      payload: { name: 'Broken', spec: { ...spec, motion: { punchIns: 9, punchInZoomPct: 110 } } } });
    expect(bad.statusCode).toBe(400);

    const editor = await teammate('EDITOR', 'editor@styles.test');
    expect((await app.inject({ method: 'POST', url: '/api/v1/editing-styles', headers: editor, payload: { name: 'Mine', spec } })).statusCode).toBe(403);
    const preview = await app.inject({ method: 'POST', url: '/api/v1/editing-styles/plan', headers: editor,
      payload: { instructions: 'captions at the top please', baseStyleId: styleId } });
    expect(preview.json().data).toMatchObject({ understood: true, baseStyleId: styleId, spec: { captions: { position: 'TOP' }, color: { profile: 'WARM' } } });

    expect((await app.inject({ method: 'PUT', url: '/api/v1/workspace/editing-style', headers: owner,
      payload: { editingStyleId: 'builtin:nope' } })).statusCode).toBe(400);
    await app.inject({ method: 'PUT', url: '/api/v1/workspace/editing-style', headers: owner, payload: { editingStyleId: styleId } });
    await app.inject({ method: 'PATCH', url: `/api/v1/creators/${creatorId}`, headers: owner, payload: { editingStyleId: styleId } });
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } })).defaultEditingStyleId).toBe(styleId);

    const removed = await app.inject({ method: 'DELETE', url: `/api/v1/editing-styles/${styleId}`, headers: owner });
    expect(removed.json().data.creatorsReset).toBe(1);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } })).defaultEditingStyleId).toBeNull();
    expect((await prisma.creatorAccount.findUniqueOrThrow({ where: { id: creatorId } })).editingStyleId).toBeNull();
    expect(await prisma.auditLog.count({ where: { workspaceId, action: { startsWith: 'EDITING_STYLE_' } } })).toBe(2);
  });

  it('round trips scene settings on a workspace copy without changing the built-in', async () => {
    const spec = structuredClone(builtInEditingStyle('builtin:number-focus')!.spec);
    const rules = spec.templates!.sequence!;
    rules.gapSec = 11;
    rules.limit = 2;
    rules.sound = false;
    const created = await app.inject({ method: 'POST', url: '/api/v1/editing-styles', headers: owner,
      payload: { name: 'Quiet numbers', spec } });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id;
    const list = await app.inject({ method: 'GET', url: '/api/v1/editing-styles', headers: owner });
    expect(list.json().data.custom.find((s: {id:string})=>s.id===id).spec.templates.sequence).toEqual(rules);
    const resolved = await styleForClip(prisma,{workspaceId,editingStyleId:null,styleJson:null},id);
    expect(resolved.spec?.templates?.sequence).toEqual(rules);
    expect(builtInEditingStyle('builtin:number-focus')!.spec.templates!.sequence!.sound).toBe(true);
    await app.inject({ method: 'DELETE', url: '/api/v1/editing-styles/'+id, headers: owner });
  });

  it('built-in styles are valid, together use every grade and transition, and Match picks one per clip', async () => {
    const ids = BUILT_IN_EDITING_STYLES.map((style) => style.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const style of BUILT_IN_EDITING_STYLES) expect(EditingStyleSpecSchema.safeParse(style.spec).success, style.id).toBe(true);
    expect(DEFAULT_EDITING_STYLE_ID).toBe('builtin:high-energy');
    const luts = new Set(BUILT_IN_EDITING_STYLES.map((style) => style.spec.color.lut).filter(Boolean));
    expect([...LUT_IDS].filter((id) => !luts.has(id))).toEqual([]);
    const transitions = new Set(BUILT_IN_EDITING_STYLES.map((style) => style.spec.motion.transition ?? 'CUT'));
    expect([...TRANSITIONS].filter((id) => !transitions.has(id))).toEqual([]);

    expect(matchedStyle('FUNNY').id).toBe('builtin:comedy');
    expect(matchedStyle('HOT_TAKE').id).toBe('builtin:hot-take');
    expect(matchedStyle('FUNNY', 'GAMEPLAY').id).toBe('builtin:gaming');
    expect(matchedStyle(null).id).toBe('builtin:studio-talk');
    for (const category of HIGHLIGHT_CATEGORIES) expect(matchedStyle(category).id).not.toBe(MATCH_STYLE_ID);

    // As the workspace default, and as a run's pick kept on the clip until its first render.
    await prisma.workspace.update({ where: { id: workspaceId }, data: { defaultEditingStyleId: MATCH_STYLE_ID } });
    const fresh = { workspaceId, editingStyleId: null, styleJson: null, id: 'no-such-clip', contentType: 'GAMEPLAY' };
    expect((await styleForClip(prisma, fresh, null)).id).toBe('builtin:gaming');
    expect((await styleForClip(prisma, { ...fresh, contentType: 'CONVERSATION' }, null)).id).toBe('builtin:studio-talk');
    expect((await styleForClip(prisma, { ...fresh, editingStyleId: MATCH_STYLE_ID }, 'builtin:cinematic')).id).toBe('builtin:gaming');
    await prisma.workspace.update({ where: { id: workspaceId }, data: { defaultEditingStyleId: null } });
  });

  it('resolves a clip style from the clip, then the creator, then the workspace', async () => {
    const clip = { workspaceId, editingStyleId: null, styleJson: null };
    expect(await styleForClip(prisma, clip, null)).toEqual({ id: null, spec: null });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { defaultEditingStyleId: 'builtin:comedy' } });
    expect((await styleForClip(prisma, clip, null)).id).toBe('builtin:comedy');
    expect((await styleForClip(prisma, clip, 'builtin:cinematic')).id).toBe('builtin:cinematic');
    const kept = { ...clip, editingStyleId: 'builtin:gaming', styleJson: JSON.stringify(builtInEditingStyle('builtin:documentary')!.spec) };
    expect((await styleForClip(prisma, kept, 'builtin:cinematic')).spec).toEqual(builtInEditingStyle('builtin:documentary')!.spec);
    expect(await styleForClip(prisma, { ...clip, editingStyleId: 'plain' }, 'builtin:cinematic')).toEqual({ id: 'plain', spec: null });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { defaultEditingStyleId: null } });
  });

  it('copies a chosen style into a new version and adjusts it from instructions', async () => {
    const clipId = await readyClip();
    const unknown = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: owner,
      payload: { baseVersion: 1, edits: { editingStyleId: 'missing-style' } } });
    expect(unknown.statusCode).toBe(400);

    const styled = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/versions`, headers: owner,
      payload: { baseVersion: 1, edits: { editingStyleId: 'builtin:news-explainer' } } });
    expect(styled.statusCode).toBe(202);
    const version = await prisma.clipVersion.findUniqueOrThrow({ where: { id: styled.json().data.version.id } });
    const spec = parseSpec(version);
    expect(spec).toMatchObject({ editingStyleId: 'builtin:news-explainer', changes: ['editingStyleId'] });
    expect(spec.style).toEqual(BUILT_IN_EDITING_STYLES.find((s) => s.id === 'builtin:news-explainer')!.spec);
    const clip = await prisma.clipJob.findUniqueOrThrow({ where: { id: clipId } });
    expect(clipForVersion(clip, spec)).toMatchObject({ editingStyleId: 'builtin:news-explainer', styleJson: JSON.stringify(spec.style) });
    // Pretend the version rendered, so the next edit builds on it.
    await prisma.clipVersion.update({ where: { id: version.id }, data: { renderStatus: 'COMPLETED' } });
    await prisma.clipJob.update({ where: { id: clipId }, data: { currentVersion: 2, editingStyleId: spec.editingStyleId ?? null, styleJson: JSON.stringify(spec.style) } });

    const vague = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/regenerate`, headers: owner,
      payload: { baseVersion: 2, instructions: 'make it better somehow' } });
    expect(vague.statusCode).toBe(400);
    const regen = await app.inject({ method: 'POST', url: `/api/v1/clips/${clipId}/regenerate`, headers: owner,
      payload: { baseVersion: 2, instructions: 'Warmer colours and bigger captions' } });
    expect(regen.statusCode).toBe(202);
    expect(regen.json().data.plannedChanges).toEqual(['Bigger captions', 'Warm colours']);
    const adjusted = parseSpec(await prisma.clipVersion.findUniqueOrThrow({ where: { id: regen.json().data.version.id } }));
    expect(adjusted).toMatchObject({
      editingStyleId: 'builtin:news-explainer', instructions: 'Warmer colours and bigger captions', changes: ['instructions'],
      // Everything else from the clip's own style stays.
      style: { captions: { sizePx: 74, position: 'TOP', background: true }, color: { profile: 'WARM' } },
    });
    expect(await prisma.auditLog.findFirst({ where: { workspaceId, action: 'CLIP_REGENERATED' } }))
      .toMatchObject({ entityId: clipId });
  });

  it('gives every preset a feel of its own: no two share all but three of their traits', () => {
    const traits = BUILT_IN_EDITING_STYLES.map(({ id, spec: { captions, motion, color, audio, templates } }) => ({ id, look: [
      captions.font, captions.accent?.font, captions.animation, captions.highlightColor, captions.background, captions.position,
      captions.uppercase, captions.wordsPerLine, color.lut ?? color.profile, audio.sfx, motion.transition, motion.zoomRhythm,
      `${motion.depthWords?.look} ${motion.depthWords?.font}`, templates?.studio, templates?.sequence?.trigger,
    ] }));
    const alike = traits.flatMap((a, i) => traits.slice(i + 1)
      .filter((b) => a.look.filter((value, trait) => value !== b.look[trait]).length < 4).map((b) => `${a.id} and ${b.id}`));
    expect(alike).toEqual([]);
  });

  it('keeps captions large enough to read on a phone', () => {
    expect(BUILT_IN_EDITING_STYLES.filter((style) => style.spec.captions.sizePx < 58).map((style) => style.id)).toEqual([]);
  });
});
