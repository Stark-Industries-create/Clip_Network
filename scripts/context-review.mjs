/** Local QA. Pass an episode, its word-timed transcript, output folder and local worker name.
 * Build shared, clip-engine and API first. No account, upload, publishing or platform calls.
 */
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { builtInEditingStyle, clipLengthsForRange } from '../packages/shared/dist/index.js';
import { selectHighlights } from '../apps/api/dist/engines/editing/source-automation.js';
import { speechTitle } from '../apps/api/dist/engines/editing/clip-titles.js';
import { clipCaptionAss } from '../apps/api/dist/engines/editing/render-clip.js';
import { motionInsert } from '../apps/api/dist/engines/editing/motion.js';
import { signalFit, signalPlan, signalInserts, signalSound, signalTitle } from '../apps/api/dist/engines/editing/signal.js';
import { studioSamples } from '../apps/api/dist/engines/editing/studio-audio.js';
import { episodeInserts, visualWindow } from '../apps/api/dist/engines/editing/context-media.js';
import { planSequence, sequenceFit, sequenceSound, sequenceShots, buildTemplateAss, contextSound, planEditTimeline, remapShots, planJumpCuts, parseSilences,
  renderVerticalShortWithSfx, redPodcastShots, redPodcastSound, colorFilter, voiceFilter, keywordsOf,
  indexEpisodeVisuals, planContextPanels, VERTICAL_FRAME } from '../packages/clip-engine/dist/index.js';

const [input, transcript, out, worker] = process.argv.slice(2);
const source = resolve(input), directory = resolve(out);
mkdirSync(directory, { recursive: true });
const run = (tool, args) => execFileSync(tool, args, { encoding: 'utf8', timeout: 240000, maxBuffer: 8e6 });
const durationSec = Number(run('ffprobe', ['-v','error','-show_entries','format=duration','-of','csv=p=0',source]));
const cues = JSON.parse(readFileSync(transcript)).cues.filter(c => c.endSec <= durationSec);
const scratch = '/tmp/review-' + randomUUID();
const remote = scratch + '/episode';
const python = (script, ...args) => JSON.parse(run('docker',['exec',worker,'/opt/clip-python/bin/python',script,...args.map(String)]));
const model = '/opt/clip-models/yunet.onnx';
const copy = (file, suffix) => run('docker', ['cp', file, worker + ':' + remote + suffix]);
run('docker',['exec',worker,'mkdir',scratch]);
try {
copy(source,'.mp4');
copy('apps/api/scripts/context-shots.py','.py');
const scan = (start, length) => python(remote+'.py', remote+'.mp4', model, start, length);
const signal=process.env.REVIEW_STYLE==='builtin:studio-signal';
const preview = [];
if(signal) {
  copy('apps/api/scripts/speaker-framing.py','-frame.py');
  for(let at=0;at<durationSec;at+=90) preview.push(...python(remote+'.py', remote+'.mp4', model,at,Math.min(90,durationSec-at),'--raw'));
} else preview.push(...scan(0, Math.min(95,durationSec)));
const tags = new Set(indexEpisodeVisuals(preview,cues,0,Infinity,Infinity).flatMap(a=>a.tags));
const score = text => 10 * keywordsOf(text).filter(k=>tags.has(k)).length + (text.includes('?') ? 3 : 0);
const picks = selectHighlights({durationSec,cues},score,12,clipLengthsForRange(18,32));
// Include complete sentences in the sample pool, even for short episode excerpts.
for (const [i,c] of cues.entries()) {
  if (i && !/[.!?]$/.test(cues[i-1].text.trim())) continue;
  for (let j=i;j<cues.length;j++) {
    const length=cues[j].endSec-c.startSec;
    if(length>32) break;
    if(length>=18 && /[.!?]$/.test(cues[j].text.trim())) picks.push({
      startSec:c.startSec,endSec:cues[j].endSec,transcript:cues.slice(i,j+1).map(x=>x.text).join(' ')
    });
  }
}
const look = builtInEditingStyle(process.env.REVIEW_STYLE || 'builtin:studio-context').spec;
const rules=look.templates?.sequence;
const candidates = picks.map(p => {
  const {startSec:start,endSec:end}=p;
  const local = t=>Math.max(0,t-start);
  const shift = c=>({...c,startSec:local(c.startSec),endSec:Math.min(end-start,local(c.endSec))});
  const speech=cues.filter(c=>c.endSec>start&&c.startSec<end).map(c=>({...shift(c),text:c.text.replace(/>>/g,'').trim(),
    words:c.words?.filter(w=>w.endSec>start&&w.startSec<end).map(shift)}));
  const assets=indexEpisodeVisuals(preview,cues,0,start,end);
  const matches=signal ? signalPlan(speech,end-start) : rules ? planSequence(rules,speech,end-start) : planContextPanels(speech,assets,end-start);
  const overlap=preview.filter(s=>s.start<end&&s.end>start).length;
  return {start,end,speech,rank:signal ? signalFit(speech,end-start)*1000 - overlap*150 + (end-start)/3 : rules ? sequenceFit(matches,p.transcript)*1000+matches.length*5-overlap*30+(end-start)/2 - (/\?$/.test(p.transcript.trim())?12:0) : matches.length*30+score(p.transcript)-overlap*30,
    still:matches.some(m=>m.still),title:signal ? signalTitle(speech,speechTitle(p.transcript)||'') : speechTitle(p.transcript)||''};
}).sort((a,b)=>b.rank-a.rank);
writeFileSync(join(directory,'candidates.json'),JSON.stringify(candidates.map(({speech,...c})=>c),null,2));
if (!candidates.length) throw new Error('No complete sample in this recording');
const selected=[candidates[0]];
const remaining=candidates.filter(c=>c.start>=selected[0].end || c.end<=selected[0].start);
const next=remaining.find(c=>c.still!==selected[0].still) ?? remaining[0];
if (next && !process.env.REVIEW_ONE) selected.push(next);
for(const [i, {start,end,speech,title}] of selected.entries()){
  const folder=join(directory,'clip'+(i+1));
  mkdirSync(folder,{recursive:true});
  const silence=run('ffmpeg',['-v','error','-ss',String(start),'-t',String(end-start),'-i',source,'-vn','-af',
    'silencedetect=n=-38dB:d=0.6,ametadata=mode=print:file=-','-f','null','-']);
  const pauseParts=planJumpCuts(parseSilences(silence.replace(/lavfi\.silence_(start|end)=/g,'silence_$1: '),end-start),end-start);
  const timeline=planEditTimeline({durationSec:end-start,cues:speech,pauseParts,zoomRhythm:look.motion.zoomRhythm});
  const {durationSec:duration,finishedCues,beats,segments}=timeline;
  const peak=beats.find(b=>b.kind==='PEAK')?.startSec;
  const frame=signal ? python(remote+'-frame.py',model,remote+'.mp4',start,end,'--solo') : python('/app/apps/api/scripts/speaker-framing.py',model,remote+'.mp4',start,end);
  const sequence=rules ? planSequence(rules,finishedCues,duration) : [];
  const speakerShots=rules ? sequenceShots(remapShots(frame.shots,segments),sequence) : redPodcastShots(remapShots(frame.shots,segments),duration,signal?undefined:peak);
  const window=rules || signal ? null : visualWindow(cues,finishedCues,start,end,durationSec);
  const spans=window?(window.start===0?preview:scan(window.start,window.end-window.start)):[];
  const brolls=signal ? await signalInserts(folder,finishedCues,duration,look.motion.broll) : rules ? [] : process.env.REVIEW_SPEECH_ONLY ? await motionInsert(folder,finishedCues,duration) : await episodeInserts({source,directory:folder,offset:0,clipStart:start,clipEnd:end,duration,
    transcript:cues,speech:finishedCues,spans,count:look.motion.broll});
  const panels=brolls.map(b=>b.panel);
  const art=buildTemplateAss(look.templates,{title,sourceStory:signal,creatorName:'',durationSec:duration,beats,speech:finishedCues,panels,sequence,
    highlightColor:look.captions.highlightColor,captionPosition:look.captions.position});
  if(art)writeFileSync(join(folder,'art.ass'),art);
  const assScript=clipCaptionAss(finishedCues,{look,captionStyle:'DEFAULT',keywords:[],stickers:false,split:false,
    letterboxed:true,speakerShots,frame:VERTICAL_FRAME,wideScale:1});
  const sfxCues=signal ? signalSound(panels,!!title && title.length<=42) : rules ? sequenceSound(sequence,rules.sound && look.audio.sfx!=='OFF') : contextSound(redPodcastSound(duration,peak),panels);
  if (process.env.REVIEW_COMPARE) {
    run('ffmpeg',['-y','-v','error','-ss',String(start),'-i',source,'-t',String(end-start),
      '-c:v','libx264','-preset','veryfast','-c:a','aac',join(folder,'before.mp4')]);
  }
  writeFileSync(join(folder,'plan.json'),JSON.stringify({start,end,title,duration,window,segments,speakerShots,beats,sequence,brolls,sfxCues},null,2));
  console.log({title,panels,shots:speakerShots.length,duration});
  await renderVerticalShortWithSfx({sourceVideoPath:source,outputMp4Path:join(folder,'output.mp4'),
    segments:segments.map(s=>({startSec:s.startSec+start,endSec:s.endSec+start})),cues:finishedCues,
    layout:'CENTER_CROP_9_16',speakerShots,wideScale:1,videoFilter:colorFilter(look.color),voiceFilter:voiceFilter(look.audio),
    brolls,assScript,overlayAssFile:art?'art.ass':null,overlayBelowCaptions:true,enableSfx:true,sfxCues,sfxSamples:await studioSamples(folder,{},signal),
    pulseScore:look.audio.pulseScore ? {volumeDb:look.audio.musicVolumeDb,duck:look.audio.duckMusic} : undefined});
}
} finally {
  // Only remove the two private copies created for this review run.
  run('docker',['exec',worker,'/opt/clip-python/bin/python','-c',
    'from pathlib import Path; import sys; [Path(p).unlink(missing_ok=True) for p in sys.argv[1:4]]; Path(sys.argv[4]).rmdir()',
    remote+'.mp4',remote+'.py',remote+'-frame.py',scratch]);
}
