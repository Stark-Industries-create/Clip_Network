/** Decode every sample and check panel timing and stream integrity, including no-match clips. */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

for (const root of process.argv.slice(2)) {
  const folders = readdirSync(root).filter(name => /^clip\d+$/.test(name));
  assert(folders.length, 'No rendered samples');
  for (const folder of folders) {
    const dir = join(root,folder);
    const file = join(dir,'output.mp4');
    const plan = JSON.parse(readFileSync(join(dir,'plan.json')));
    const {streams} = JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',file]));
    const v = streams.find(s=>s.codec_type==='video');
    const a = streams.find(s=>s.codec_type==='audio');
    assert(v?.width===1080 && v.height===1920 && a);
    assert(Math.abs(Number(v.duration)-plan.duration)<0.15);
    assert(Math.abs(Number(v.duration)-Number(a.duration))<0.15);
    for (const {panel,source,file:asset} of plan.brolls) {
      assert(['EPISODE','MOTION','COLLECTION'].includes(source));
      assert(panel.atSec>=0 && panel.atSec+panel.durationSec<=plan.duration);
      assert(plan.sfxCues.some(c=>Math.abs(c.atSec-panel.atSec)<0.25));
      if (source==='COLLECTION') {
        const overlay = readFileSync(join(dir,'art.ass'),'utf8');
        assert(overlay.includes(panel.credit) && panel.credit.includes('CC BY'));
        const sample = (path,at,crop='') => execFileSync('ffmpeg',['-v','error','-ss',String(at),
          '-i',path,'-frames:v','1','-vf',crop+'scale=64:36,format=gray','-f','rawvideo','-']);
        for (const t of [0.65, panel.durationSec-0.65]) {
          const expected=sample(join(dir,asset),t);
          const actual=sample(file,panel.atSec+t,'crop=960:540:60:216,');
          assert.equal(actual.length,64*36);
          assert.equal(expected.length,actual.length);
          const error=actual.reduce((sum,n,i)=>sum+Math.abs(n-expected[i]),0)/actual.length;
          assert(error<18,'Rendered insert does not match '+asset+' at '+t+'s, error '+error);
        }
      }
    }
    execFileSync('ffmpeg',['-v','error','-xerror','-i',file,'-f','null','-']);
    console.log(dir,v.duration,'seconds', plan.brolls.map(b=>b.panel.label));
  }
}
