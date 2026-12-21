import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { builtInEditingStyle } from '../packages/shared/dist/index.js';
import { buildStyledAss, buildTemplateAss, planStoryBeats, colorFilter } from '../packages/clip-engine/dist/index.js';

// Run from the repository root after building shared and clip-engine. Uses the local NASA QA fixture.
const dir = 'renders/studio';
mkdirSync(dir, { recursive: true });
const { cues } = JSON.parse(readFileSync('data/nasa-render-qa/actual-transcript.json', 'utf8'));
const speech = cues.filter(c => c.startSec >= 16.5 && c.endSec <= 26.5)
  .map(c => ({ ...c, startSec: c.startSec - 16.5, endSec: c.endSec - 16.5 }));
const beats = planStoryBeats(speech, 10);
const ff = args => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args], { cwd: dir });
const ids = ['clean-minimal', 'studio-ink', 'studio-pulse', 'studio-air'];
for (const id of ids) {
  const { spec } = builtInEditingStyle('builtin:' + id);
  const overlay = buildTemplateAss(spec.templates, {
    title: 'Growing food in space', creatorName: 'NASA', durationSec: 10, beats, speech,
    highlightColor: spec.captions.highlightColor, captionPosition: spec.captions.position,
  });
  writeFileSync(dir + '/' + id + '.ass', buildStyledAss(speech, spec.captions));
  if (overlay) writeFileSync(dir + '/' + id + '-art.ass', overlay);
  const filters = ['crop=202:360:154:0', 'scale=720:1280', 'setsar=1', 'fps=30', colorFilter(spec.color),
    overlay && 'ass=' + id + '-art.ass', 'ass=' + id + '.ass'].filter(Boolean);
  ff(['-ss', '16.5', '-i', '../../data/nasa-render-qa/source.mp4', '-t', '10', '-vf', filters.join(','),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', id + '.mp4']);
}
const grid = ids.map((id, i) => {
  const header = readFileSync(dir + '/' + id + '.ass', 'utf8').split('Dialogue:')[0];
  writeFileSync(dir + '/' + id + '-label.ass', header +
    'Dialogue: 0,0:00:00.00,0:00:10.00,ClipCaption,,0,0,0,,{\\an5\\pos(540,46)\\fs48\\bord0\\shad0}' + id.toUpperCase() + '\n');
  return '[' + i + ':v]scale=360:640,drawbox=y=0:w=iw:h=32:color=black:t=fill,ass=' + id + '-label.ass[v' + i + ']';
}).join(';');
ff([...ids.flatMap(id => ['-i', id + '.mp4']), '-filter_complex', grid + ';[v0][v1][v2][v3]hstack=inputs=4[out]',
  '-map', '[out]', '-map', '0:a', '-c:a', 'copy', '-c:v', 'libx264', '-crf', '17', '-movflags', '+faststart', 'compare.mp4']);
ff(['-i', 'compare.mp4', '-vf', 'select=eq(n\\,34)+eq(n\\,207),scale=960:-1,tile=1x2', '-frames:v', '1', 'preview.jpg']);
