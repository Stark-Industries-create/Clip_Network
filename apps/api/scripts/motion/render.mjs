import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';

const [output, props] = process.argv.slice(2);
const serveUrl = process.env.CLIP_MOTION_BUNDLE || (output && process.env.CLIP_MOTION_ENABLED === 'true' ? '/opt/clip-motion' : null) || await bundle({
  entryPoint: fileURLToPath(new URL('./entry.jsx', import.meta.url)),
  ...(process.env.CLIP_MOTION_BUILD ? {outDir: process.env.CLIP_MOTION_BUILD} : {}),
});
if (output) {
  const inputProps = JSON.parse(await readFile(props,'utf8'));
  const options = { serveUrl, inputProps, browserExecutable: process.env.CLIP_MOTION_BROWSER || '/usr/bin/chromium' };
  const composition = await selectComposition({...options, id:'Quote'});
  await renderMedia({...options, composition, outputLocation:output, codec:'h264', muted:true,
    concurrency:2, crf:16, timeoutInMilliseconds:20000 });
}
