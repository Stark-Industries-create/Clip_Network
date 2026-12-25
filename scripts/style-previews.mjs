import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { BUILT_IN_EDITING_STYLES } from '../packages/shared/dist/index.js';
import {
  assTime, canvasPictureFilter, chooseWordCards, hideCaptionsDuring, withCanvas, wordCardBlurFilter,
  LUT_FILE_NAME, buildLutCube, buildStyledAss, buildTemplateAss, chooseDepthWords, choosePunchIns, colorFilter, monoPunchFilter, planStoryBeats,
  planZoomRhythm, punchInFilter, punchShotRanges, statCardsFor, wordPictureAss, WORD_PICTURE_SIZE, zoomShotsFilter,
} from '../packages/clip-engine/dist/index.js';

/**
 * Example videos for every built-in style: the app's own caption, colour, zoom and graphics code over stock footage
 * (Pexels licence, free to use and edit), with sample words. Run it again after changing a built-in style.
 *
 *   node scripts/style-previews.mjs <fonts folder> <footage folder> [style-id ...]
 *   node scripts/style-previews.mjs --extras <fonts folder> <footage folder> [product/captions ...]
 *
 * The footage folder holds <number>.mp4 for each number in SCENES, downloaded from that video's Pexels page (portrait, 720 wide).
 * Styles with words behind the speaker also need PERSON_MASK_MODEL and YOUTUBE_SOURCE_PYTHON as in the worker image.
 * The fonts are those of Dockerfile.api: fonts-dejavu-core, fonts-noto-core and deploy/caption-fonts.
 */
const extras = process.argv.includes('--extras');
const [fontsDir, footageArg, ...only] = process.argv.slice(2).filter((arg) => arg !== '--extras');
if (!fontsDir || !footageArg) throw new Error('Pass the folder with the caption fonts, then the folder with the stock videos.');
const footageDir = resolve(footageArg);
const media = resolve('apps/web/public/media');
/** Styles that open on a title need time for the word after it. */
const lengthOf = ({ templates }) => templates?.hookTitle || templates?.studio || templates?.wordCards ? 8 : 5;

/** One stock video per style (https://www.pexels.com/video/<number>/), with sample words that fit the picture, and where in it to start. */
const SCENES = {
  gaming: [7914826, 'No way that just worked. One hit left and we win!', ['win']],
  'reaction-stream': [8128495, 'Wait, look at the score. That was insane!', ['insane']],
  'high-energy': [5020390, 'Turn it up. This is the biggest night of the year!', ['biggest']],
  'viral-pace': [8628513, 'Ten tries failed. Then something magic happened.', ['magic']],
  comedy: [18503942, 'She said one word. We were laughing for an hour.', ['laughing']],
  'sports-hype': [33344749, 'Two seconds on the clock. Nobody thought it was possible.', ['possible']],
  'neon-room': [7261920, 'We had no money left. Only one idea kept us alive.', ['money'], 10],
  'colour-pop': [8626647, 'I opened the email at midnight. We won the award!', ['midnight'], 1.2],
  'cut-out-poster': [8724452, 'Stop chasing followers. Start building trust today.', ['followers'], 2],
  match: [9384669, 'I film it all in one take. Then the edit is easy.', ['easy']],
  'podcast-premium': [6944305, 'Nobody tells you this. The first year is the hardest.', ['hardest']],
  'interview-cut': [8873210, 'So what changed for you? I stopped asking for permission.', ['permission']],
  'street-interview': [8246857, 'What would you tell your younger self? Be fearless and start now.', ['fearless']],
  'hot-take': [8048492, 'I will say it. Pineapple belongs on pizza.', ['pineapple']],
  'studio-talk': [38161397, 'I wrote it down every day. Nobody asked me to do it. One small habit gave me discipline for life.', ['discipline']],
  'studio-signal': [8246970, 'What happened next? We had the plan and we had the team. Then a complete stranger changed all of it.', ['stranger']],
  'studio-context': [6951169, 'Read the comments first. They tell you what people want. Your next great story is waiting in there.', ['story']],
  'studio-red': [7599934, 'One verse, one take. We tried it ten more times. The first version still gave us goosebumps that night.', ['goosebumps']],
  'studio-ink': [6878736, 'Ask the question. Everybody is thinking it. It needs real courage in a very quiet room.', ['courage']],
  'studio-pulse': [8134927, 'Good light and clean sound. The real secret is showing up. That is all you need to begin.', ['secret']],
  'studio-air': [7706761, 'Slow down and listen. People tell you the truth when you wait. Do not plan your answer yet.', ['truth']],
  educational: [6324572, 'Step one, read the question. Step two, find the pattern.', ['pattern']],
  'news-explainer': [7643854, 'Prices moved again this week. Here is the real reason.', ['reason']],
  'money-talk': [8688103, 'Know your costs first. Then protect your profit.', ['profit']],
  'tech-review': [6595460, 'The battery is unbelievable for this price. It lasted 2 days.', ['unbelievable']],
  'step-guide': [7647797, 'First, write the problem down. Next, solve the smallest part.', ['problem']],
  'number-focus': [7413805, 'We started with 12 people. Today we serve 40 countries.', ['countries']],
  'marker-notes': [8853417, 'Write the goal at the top. Then work backwards.', ['goal']],
  documentary: [8724213, 'We left before sunrise. The ocean decided the rest.', ['ocean']],
  cinematic: [6099462, 'The city goes quiet at two. That is my favourite silence.', ['silence']],
  'true-crime': [8724219, 'The street was empty. One light was still on. She stopped at the corner and heard footsteps behind her.', ['footsteps']],
  'food-vlog': [10432003, 'Fresh herbs go in last. Taste it before you serve.', ['fresh'], 1.4],
  motivation: [8042688, 'You will not feel ready. Courage comes after you start.', ['courage']],
  'fitness-coach': [6454274, 'Warm up for five minutes. Your knees will thank you.', ['knees']],
  'calm-teacher': [6019962, 'Breathe in for four. Let the shoulders drop.', ['shoulders']],
  'clean-minimal': [8136210, 'Here is the honest answer. You need one good idea.', ['honest']],
  'serif-accent': [6962123, 'Wear the bold color. Confidence does the rest.', ['confidence']],
  'grey-reveal': [6930967, 'I thought about it all night. The answer was simple.', ['simple']],
  handwritten: [7191514, 'She wrote me a letter. I never found the courage.', ['letter'], 1.2],
  'editorial-italic': [36931662, 'I never plan the colors. Beauty finds its own way.', ['beauty']],
  'bold-creator': [8135207, 'Three products. One brutal review. Let us begin.', ['brutal']],
  'story-headline': [8688926, 'So I open the door. The room is dark and nobody moves. Then I hear my whole family sing.', ['family']],
  'glow-keywords': [7774739, 'Close your eyes. Now listen to the bass.', ['bass']],
  'stacked-statement': [8716996, 'Say less. Mean every word of it.', ['less']],
  'one-word': [8814493, 'Try again. Make it effortless.', ['effortless']],
  'condensed-caps': [8847881, 'Know your power. Then make the first move.', ['power']],
  'card-cuts': [8731465, 'Everybody wants the result at the end. But almost nobody loves the boring middle. That is where it gets made.', ['boring', 'made']],
  'lights-down': [7647331, 'We planned for every single thing. Then the whole plan changed. That was the lucky part.', ['changed', 'lucky']],
  'night-frame': [13929852, 'He read one page a day. A year later he had finished twelve books.', ['page'], 0.5, 'One page a day changed everything'],
  'paper-frame': [5008935, 'Paint what you see. Then paint what you remember.', ['remember'], 0.5, 'What a year of painting teaches you'],
  'colour-block': [8136208, 'Cut the first ten seconds. Nobody needs your intro.', ['intro'], 0.5, 'Three edits that keep people watching'],
  'soft-pill': [8048475, 'Put the phone in another room. Your focus comes back in a week.', ['focus']],
  'note-and-shout': [5586538, 'You already know the answer. You need the courage to say it.', ['courage']],
  'film-subtitles': [10640539, 'Nobody saw the early mornings. They only saw the dance.', ['dance']],
  'pastel-pop': [13929662, 'This is your sign to rest. Take the long lunch today.', ['rest']],
};

/**
 * Clips made for one place each, so nobody sees the same person twice between the site and our emails: where it goes
 * under public/media, the style, then the scene as above. `--extras` renders these instead of the style examples.
 */
const EXTRAS = {
  'product/captions': ['high-energy', 32832185, 'They told me to quit. So I doubled the work.', ['quit']],
  'product/rules': ['clean-minimal', 7594999, 'Here is what I use every day. Nothing else made the list.', ['every']],
  'product/approval': ['food-vlog', 7690410, 'Keep it simple. Good butter does the work.', ['simple']],
  'product/posting': ['colour-pop', 9187875, 'We said one take. It took us forty.', ['forty']],
  'product/waiting': ['podcast-premium', 10373953, 'I almost missed the call. It changed my career.', ['missed']],
  'email/sample-podcast-premium': ['podcast-premium', 6892736, 'Nobody tells you this. The first year is the hardest.', ['hardest']],
  'email/sample-sports-hype': ['sports-hype', 17226190, 'I said yes first. Then I learned how to do it.', ['learned']],
  'email/sample-gaming': ['gaming', 9071005, 'No way that just worked. One hit left and we win!', ['win']],
  'email/set-1': ['food-vlog', 4253139, 'Salt it early. Then leave it alone.', ['early']],
  'email/set-2': ['money-talk', 7414130, 'Charge for the result. Never for the hours.', ['result']],
  'email/set-3': ['neon-room', 8128502, 'We were down to one life. Then she found the door.', ['life']],
  'email/set-4': ['interview-cut', 9032413, 'I filmed for a year. Nobody watched, and I kept going.', ['year']],
  'email/set-5': ['serif-accent', 8993481, 'Soft light first. Everything else comes after.', ['light']],
  'email/set-6': ['true-crime', 10464574, 'Nobody heard a sound. The door was still open.', ['sound']],
};

/** Sample words spread evenly over the clip, one cue per sentence. */
function speechOf(text, DURATION) {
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

/** The words of a depth style over the graded picture: the worker's own depth-words.py, on the same plate. */
async function depthInserts(id, work, cues, keywords, { captions, motion, templates }, punches, cards) {
  const DURATION = lengthOf({ templates });
  const look = motion.depthWords;
  const words = chooseDepthWords(cues, DURATION, { keywords, cuts: punches.flatMap((p) => [p.startSec, p.endSec]), limit: look.limit,
    // Never at the same time as a title or a number card, as in the app.
    avoid: [...cards.map((card) => ({ startSec: card.atSec, endSec: card.atSec + card.durationSec })), ...(templates?.studio && templates.studio !== 'RED' ? [{ startSec: DURATION - 1.5, endSec: DURATION }] : []),
      ...(DURATION > 5 && !templates.wordCards ? [{ startSec: 0, endSec: templates.studio && templates.studio !== 'RED' ? 2.7 : 4.5 }] : []),
      ...statCardsFor(templates, cues, DURATION).map((card) => ({ startSec: card.atSec, endSec: card.atSec + card.durationSec }))] });
  await Promise.all(words.map(async ({ word, spoken, atSec, durationSec }, index) => {
    writeFileSync(join(work, `w${index}.ass`), wordPictureAss({ word, spoken }, look.font ?? 'Anton', captions.font));
    await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=black:s=${WORD_PICTURE_SIZE}`, '-vf', `ass=w${index}.ass`,
      '-frames:v', '1', '-update', '1', `w${index}.png`], { cwd: work });
    await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(atSec), '-i', 'plate.mp4', '-t', String(durationSec),
      '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '4', '-crf', '12', `p${index}.mp4`], { cwd: work });
  }));
  writeFileSync(join(work, 'job.json'), JSON.stringify({
    model: process.env.PERSON_MASK_MODEL, threads: 4,
    moments: words.map(({ saidSec, atSec }, index) => ({
      video: `p${index}.mp4`, word: `w${index}.png`, output: `d${index}.mp4`, look: look.look, color: captions.highlightColor,
      at: Math.round((saidSec - atSec) * 30),
      ...({ TOP: { top: 0.24, bottom: 0.64 }, MIDDLE: { bottom: 0.5 }, BOTTOM: { bottom: 0.52 } })[captions.position],
    })),
  }));
  const { stdout } = await run(process.env.YOUTUBE_SOURCE_PYTHON || 'python3', [resolve('apps/api/scripts/depth-words.py'), 'job.json'],
    { cwd: work, maxBuffer: 1 << 24 });
  return JSON.parse(stdout).moments.flatMap((moment, index) => {
    if (!moment.ok) console.log(`  ${id}, ${words[index].word}: ${moment.reason}`);
    return moment.ok ? [{ file: `d${index}.mp4`, atSec: words[index].atSec + moment.start / 30 }] : [];
  });
}
async function render({ style, id, scene, name }) {
  const out = join(media, dirname(name));
  mkdirSync(out, { recursive: true });
  if (!scene) throw new Error(`Give ${id} its own stock video and words in SCENES.`);
  const [footage, text, keywords, start = 0.5] = scene;
  const { captions, color, motion, templates } = style.spec;
  const DURATION = lengthOf(style.spec);
  const cues = speechOf(text, DURATION);
  const beats = planStoryBeats(cues, DURATION, keywords);
  const shots = planZoomRhythm(cues, DURATION, { rhythm: motion.zoomRhythm, punchZoom: motion.punchInZoomPct / 100, keywords });
  const punches = shots.length ? [] : choosePunchIns(cues, DURATION, motion, keywords);
  const cards = templates?.wordCards ? chooseWordCards(cues, DURATION, { ...templates.wordCards, keywords }) : [];
  const title = scene[4] ?? text.split(/(?<=[.?!])/)[0].replace(/[.!]$/, '');
  const drawn = (ass) => (templates?.canvas ? withCanvas(ass, templates.canvas, { title, captions, keywords }) : hideCaptionsDuring(ass, cards, assTime));
  const overlay = buildTemplateAss(templates, {
    title, wordCards: cards, creatorName: 'Your show', durationSec: DURATION, beats, speech: cues,
    highlightColor: captions.highlightColor, captionPosition: captions.position, statCards: statCardsFor(templates, cues, DURATION),
    seamCaptions: captions.position === 'MIDDLE',
  });
  const work = mkdtempSync(join(tmpdir(), 'look-'));
  try {
    writeFileSync(join(work, 'captions.ass'), drawn(buildStyledAss(cues, captions, { keywords })));
    if (overlay) writeFileSync(join(work, 'art.ass'), overlay);
    if (color.lut) writeFileSync(join(work, LUT_FILE_NAME), buildLutCube(color.lut, color.lutStrength ?? 100));
    // A drive letter's colon ends an option in a filter, so it is escaped.
    const fonts = resolve(fontsDir).replace(/\\/g, '/').replace(':', '\\:');
    const picture = [
      'fps=30,scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,setsar=1', colorFilter(color), wordCardBlurFilter(cards, templates?.wordCards),
      motion.monoPunchIns ? monoPunchFilter(shots.length ? punchShotRanges(shots) : punches) : null,
      shots.length ? zoomShotsFilter(shots) : punchInFilter(punches, motion.punchInZoomPct),
      templates?.canvas ? canvasPictureFilter(captions) : null,
    ].filter(Boolean).join(',');
    const lettering = [
      overlay && !cards.length && `ass=art.ass:fontsdir='${fonts}'`, `ass=captions.ass:fontsdir='${fonts}'`,
      overlay && cards.length && `ass=art.ass:fontsdir='${fonts}'`, 'scale=540:960:flags=lanczos,format=yuv420p',
    ].filter(Boolean).join(',');
    const video = join(media, `${name}.mp4`);
    let input = ['-stream_loop', '-1', '-ss', String(start), '-i', join(footageDir, `${footage}.mp4`)];
    let stillAt = 1.6;
    let graph = `[0:v]${picture},${lettering}[v]`;
    if (motion.depthWords) {
      await run('ffmpeg', ['-v', 'error', '-y', ...input, '-t', String(DURATION), '-an', '-vf', picture, '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '4', '-crf', '10', 'plate.mp4'], { cwd: work });
      const inserts = await depthInserts(id, work, cues, keywords, style.spec, punches, cards);
      if (inserts.length) stillAt = inserts[0].atSec + 0.9;
      input = ['-i', 'plate.mp4', ...inserts.flatMap(({ file }) => ['-i', file])];
      graph = inserts.map(({ atSec }, i) => `[${i + 1}:v]setpts=PTS-STARTPTS+${atSec.toFixed(4)}/TB[d${i}];`
        + `[${i ? `o${i - 1}` : '0:v'}][d${i}]overlay=eof_action=pass[o${i}];`).join('')
        + `[${inserts.length ? `o${inserts.length - 1}` : '0:v'}]${lettering}[v]`;
    }
    await run('ffmpeg', ['-v', 'error', '-y', '-threads', '2', ...input, '-t', String(DURATION), '-an', '-filter_complex', graph, '-map', '[v]',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '29', '-r', '30', '-movflags', '+faststart', video], { cwd: work });
    await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(stillAt), '-i', video, '-frames:v', '1', '-q:v', '5', join(media, `${name}.jpg`)]);
    console.log(id, `${Math.round(statSync(video).size / 1024)} KB`);
  } finally { rmSync(work, { recursive: true, force: true }); }
}

const styleOf = (id) => BUILT_IN_EDITING_STYLES.find((style) => style.id === `builtin:${id}`);
const queue = (extras
  ? Object.entries(EXTRAS).map(([name, [id, ...scene]]) => ({ style: styleOf(id), id: name, scene, name }))
  : BUILT_IN_EDITING_STYLES.map((style) => { const id = style.id.replace('builtin:', ''); return { style, id, scene: SCENES[id], name: `looks/${id}` }; }))
  .filter(({ id }) => !only.length || only.includes(id));
await Promise.all(Array.from({ length: Number(process.env.PREVIEW_JOBS) || 3 }, async () => { while (queue.length) await render(queue.shift()); }));
