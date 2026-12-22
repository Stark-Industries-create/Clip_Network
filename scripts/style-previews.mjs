import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { BUILT_IN_EDITING_STYLES } from '../packages/shared/dist/index.js';
import {
  LUT_FILE_NAME, buildLutCube, buildStyledAss, buildTemplateAss, choosePunchIns, colorFilter, monoPunchFilter, planStoryBeats,
  planZoomRhythm, punchInFilter, punchShotRanges, statCardsFor, zoomShotsFilter,
} from '../packages/clip-engine/dist/index.js';

/**
 * Example videos for every built-in style: the app's own caption, colour, zoom and graphics code over stock footage
 * (Pexels licence, free to use and edit), with sample words. Run it again after changing a built-in style.
 *
 *   node scripts/style-previews.mjs <fonts folder> <footage folder> [style-id ...]
 *
 * The footage folder holds <number>.mp4 for each number in SCENES, downloaded from that video's Pexels page (portrait, 720 wide).
 * The fonts are those of Dockerfile.api: fonts-dejavu-core, fonts-noto-core and deploy/caption-fonts.
 */
const [fontsDir, footageArg, ...only] = process.argv.slice(2);
if (!fontsDir || !footageArg) throw new Error('Pass the folder with the caption fonts, then the folder with the stock videos.');
const footageDir = resolve(footageArg);
const out = resolve('apps/web/public/media/looks');
mkdirSync(out, { recursive: true });
const DURATION = 5;

/** One stock video per style (https://www.pexels.com/video/<number>/), with sample words that fit the picture, and where in it to start. */
const SCENES = {
  gaming: [7914826, 'No way that just worked. One hit left and we win!', ['win']],
  'reaction-stream': [8128502, 'Wait, look at the score. That was insane!', ['insane'], 3.4],
  'high-energy': [7722230, 'Hands up, everybody. This is the big one!', ['big']],
  'viral-pace': [9723988, 'Ten tries. Ten falls. Then this one landed.', ['landed']],
  comedy: [9187875, 'She said one word. We lost it for an hour.', ['lost']],
  'sports-hype': [5586538, 'Two seconds left. He never looked at the clock.', ['never'], 7.2],
  match: [9384669, 'I film it all in one take. Then the edit is easy.', ['easy']],
  'podcast-premium': [6948555, 'Nobody tells you this. The first year is the hardest.', ['hardest']],
  'interview-cut': [6944286, 'So what changed for you? I stopped waiting for permission.', ['permission']],
  'street-interview': [8246857, 'What would you tell your younger self? Start before you feel ready.', ['ready']],
  'hot-take': [8628513, 'I will say it. Pineapple belongs on pizza.', ['pineapple']],
  'studio-talk': [7600048, 'I wrote it down every day. That habit changed everything.', ['everything']],
  'studio-signal': [10464574, 'We are live from the scene. Here is what we know.', ['live']],
  'studio-context': [13929852, 'Read the comments first. Your next idea is in there.', ['idea']],
  'studio-red': [8134927, 'One verse, one take. That is the version we kept.', ['version']],
  'studio-ink': [6878736, 'Ask the question. The whole room is thinking it.', ['question']],
  'studio-pulse': [8993487, 'Good light, clean sound. That is the whole setup.', ['light']],
  'studio-air': [7491478, 'Slow down and listen. People tell you what they need.', ['listen']],
  educational: [6324536, 'Step one, read the question. Step two, move the numbers.', ['numbers']],
  'news-explainer': [7647797, 'Here is what changed this week. And why it matters.', ['matters']],
  'money-talk': [6100901, 'Know your costs first. Then set the price.', ['price']],
  'tech-review': [7191514, 'I used it for 30 days. The battery surprised me.', ['battery']],
  'step-guide': [7102423, 'First, thread the beads. Next, tie the knot twice.', ['knot']],
  'number-focus': [7413799, 'We started with 12 people. Today we serve 40 countries.', ['countries']],
  'marker-notes': [8853417, 'Write the goal at the top. Then work backwards.', ['goal']],
  documentary: [17628468, 'They leave before sunrise. The sea decides the rest.', ['sea']],
  cinematic: [17226190, 'The city goes quiet at two. That is when I walk.', ['quiet']],
  'true-crime': [19157961, 'The street was empty. One light was still on.', ['light']],
  'food-vlog': [4253139, 'Taste it before you add salt. Trust me on this.', ['salt']],
  motivation: [19523592, 'You will not feel like it. Go anyway.', ['anyway']],
  'fitness-coach': [6454274, 'Warm up for five minutes. Your knees will thank you.', ['knees']],
  'calm-teacher': [6019962, 'Breathe in for four. Let the shoulders drop.', ['breathe']],
  'clean-minimal': [8136208, 'Here is the honest answer. You need one good idea.', ['idea']],
  'serif-accent': [6962120, 'Wear the bold color. Keep the rest simple.', ['bold']],
  'grey-reveal': [6930967, 'I thought about it all night. The answer was simple.', ['simple']],
  handwritten: [20018950, 'Pour slowly from the side. The heart draws itself.', ['heart']],
  'editorial-italic': [5008935, 'I never plan the colors. The first one picks the next.', ['colors']],
  'bold-creator': [13929662, 'Three products. One honest review.', ['honest']],
  'story-headline': [18503899, 'So I open the door. And the whole street is there.', ['door']],
  'glow-keywords': [7774739, 'Close your eyes. Now listen to the bass.', ['bass']],
  'stacked-statement': [8716996, 'Say less. Mean every word of it.', ['less']],
  'one-word': [10640539, 'Again. Until it looks easy.', ['easy']],
  'condensed-caps': [4761422, 'Keep your guard up. Move first.', ['guard']],
};

/** Sample words spread evenly over the clip, one cue per sentence. */
function speechOf(text) {
  const words = text.split(' ');
  const step = (DURATION - 0.5) / words.length;
  const cues = [];
  words.forEach((word, index) => {
    const at = { startSec: +(0.1 + index * step).toFixed(3), endSec: +(0.1 + (index + 0.92) * step).toFixed(3), text: word };
    const last = cues.at(-1);
    if (!last || /[.?!]$/.test(last.text)) cues.push({ ...at, words: [at] });
    else { last.text += ` ${word}`; last.endSec = at.endSec; last.words.push(at); }
  });
  return cues;
}

const run = promisify(execFile);
async function render(style) {
  const id = style.id.replace('builtin:', '');
  const scene = SCENES[id];
  if (!scene) throw new Error(`Give ${id} its own stock video and words in SCENES.`);
  const [footage, text, keywords, start = 0.5] = scene;
  const { captions, color, motion, templates } = style.spec;
  const cues = speechOf(text);
  const beats = planStoryBeats(cues, DURATION, keywords);
  const shots = planZoomRhythm(cues, DURATION, { rhythm: motion.zoomRhythm, punchZoom: motion.punchInZoomPct / 100, keywords });
  const punches = shots.length ? [] : choosePunchIns(cues, DURATION, motion, keywords);
  const overlay = buildTemplateAss(templates, {
    title: text.split(/(?<=[.?!])/)[0].replace(/[.!]$/, ''), creatorName: 'Your show', durationSec: DURATION, beats, speech: cues,
    highlightColor: captions.highlightColor, captionPosition: captions.position, statCards: statCardsFor(templates, cues, DURATION),
    seamCaptions: captions.position === 'MIDDLE',
  });
  const work = mkdtempSync(join(tmpdir(), 'look-'));
  try {
    writeFileSync(join(work, 'captions.ass'), buildStyledAss(cues, captions, { keywords }));
    if (overlay) writeFileSync(join(work, 'art.ass'), overlay);
    if (color.lut) writeFileSync(join(work, LUT_FILE_NAME), buildLutCube(color.lut, color.lutStrength ?? 100));
    // A drive letter's colon ends an option in a filter, so it is escaped.
    const fonts = resolve(fontsDir).replace(/\\/g, '/').replace(':', '\\:');
    const filters = [
      'fps=30,scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,setsar=1', colorFilter(color),
      motion.monoPunchIns ? monoPunchFilter(shots.length ? punchShotRanges(shots) : punches) : null,
      shots.length ? zoomShotsFilter(shots) : punchInFilter(punches, motion.punchInZoomPct),
      overlay && `ass=art.ass:fontsdir='${fonts}'`, `ass=captions.ass:fontsdir='${fonts}'`, 'scale=540:960:flags=lanczos,format=yuv420p',
    ].filter(Boolean).join(',');
    const video = join(out, `${id}.mp4`);
    await run('ffmpeg', ['-v', 'error', '-y', '-threads', '2', '-stream_loop', '-1', '-ss', String(start), '-i', join(footageDir, `${footage}.mp4`), '-t', String(DURATION), '-an', '-vf', filters,
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '30', '-r', '30', '-movflags', '+faststart', video], { cwd: work });
    await run('ffmpeg', ['-v', 'error', '-y', '-ss', '1.6', '-i', video, '-frames:v', '1', '-q:v', '5', join(out, `${id}.jpg`)]);
    console.log(id, `${Math.round(statSync(video).size / 1024)} KB`);
  } finally { rmSync(work, { recursive: true, force: true }); }
}

const queue = BUILT_IN_EDITING_STYLES.filter((style) => !only.length || only.includes(style.id.replace('builtin:', '')));
await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) await render(queue.shift()); }));
