import { describe,expect,it } from 'vitest';
import { builtInEditingStyle, EditingStyleSpecSchema, DEFAULT_EDITING_STYLE_ID } from '@clip-network/shared';
import { planSequence, sequenceFit, sequenceShots, sequenceSound } from '../sequence.js';
import { buildTemplateAss } from '../edit-plan.js';

const spec=(name:string)=>EditingStyleSpecSchema.parse(builtInEditingStyle('builtin:'+name)!.spec);
const cue=(text:string,startSec:number,endSec=startSec+2)=>({text,startSec,endSec});
const measure=spec('number-focus').templates!.sequence!;
const interview=spec('interview-cut').templates!.sequence!;
const steps=spec('step-guide').templates!.sequence!;

describe('speech-driven presets',()=>{
  it('preserves existing defaults and accepts serialized presets',()=>{
    expect(DEFAULT_EDITING_STYLE_ID).toBe('builtin:high-energy');
    expect(JSON.parse(JSON.stringify(spec('step-guide'))).templates.sequence).toEqual(steps);
  });
  it('waits for the answer, then restores the detected speaker',()=>{
    const scenes=planSequence(interview,[cue('What changed today?',1,3),cue('Why now?',3,4),cue('Demand increased.',4)],12);
    expect(scenes).toEqual([{kind:'QUESTION',text:'What changed today?',startSec:1,endSec:4}]);
    expect(sequenceShots([{start:0,end:7,center:0.6}],scenes)).toEqual([
      {start:0,end:1,center:0.6},{start:4,end:7,center:0.6}]);
    expect(sequenceSound(scenes,interview.sound)).toEqual([]);
    expect(planSequence(interview,[cue('What changed today?',1)],12)).toEqual([]);
  });
  it('retains units, spaces graphics and avoids blocked or duplicated claims',()=>{
    const speech=[cue('2025 was different.',0),cue('25 million users.',3),cue('5 days.',6),
      cue('25 million users.',10),cue('12%.',14),cue('20 dollars.',20)];
    const scenes=planSequence(measure,speech,26,[{startSec:14,endSec:16}]);
    expect(scenes.map(s=>s.text)).toEqual(['25 million users','20 dollars']);
    expect(sequenceSound(scenes,true).map(s=>s.atSec)).toEqual([2.89,19.89]);
    expect(sequenceSound([],true)).toEqual([]);
    expect(planSequence({...measure,limit:1},speech,26)).toHaveLength(1);
    const ass=buildTemplateAss(spec('number-focus').templates,{sequence:scenes,title:'',creatorName:'',durationSec:26});
    expect(ass).toContain('MILLION USERS');
    expect(ass).not.toContain('12%');
  });
  it('requires consecutive list markers and never invents a missing step',()=>{
    const one=cue('First, choose a topic.',2);
    expect(planSequence(steps,[one,cue('Third, export it.',8)],16)).toEqual([]);
    expect(planSequence(steps,[one,cue('Second, record it.',8)],16).map(s=>s.step)).toEqual([1,2]);
    expect(planSequence(steps,[cue('First place.',2),cue('Second chance.',8)],16)).toEqual([]);
  });
  it('retains the denominator and prefers a direct opening over a promotion',()=>{
    const line='We had 1% of the market.';
    const scenes=planSequence(measure,[cue(line,1)],22);
    expect(scenes[0]?.text).toBe('1% of the market');
    expect(sequenceFit(scenes,line)).toBeGreaterThan(sequenceFit(scenes,'Subscribe to our channel. '+line));
    expect(sequenceFit([],line)).toBe(0);
  });
});
