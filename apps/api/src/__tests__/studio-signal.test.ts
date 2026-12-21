import {describe,expect,it} from 'vitest';
import {builtInEditingStyle,EditingStyleSpecSchema} from '@clip-network/shared';
import {buildTemplateAss} from '@clip-network/clip-engine';
import {signalFit,signalPlan,signalSound,signalTitle} from '../engines/editing/signal.js';
import {studioSample} from '../engines/editing/studio-audio.js';

const cue=(text:string,startSec:number)=>({text,startSec,endSec:startSec+1.8});
const speech=[cue('What is a processor?',0),cue('This silicon chip',5),cue('contains billions of transistors.',13)];

describe('Studio Signal',()=>{
  it('keeps the original question and credits real footage',()=>{
    const spec=EditingStyleSpecSchema.parse(builtInEditingStyle('builtin:studio-signal')!.spec);
    const panels=signalPlan(speech,23).map(s=>s.panel);
    expect(panels.map(p=>p.label)).toEqual(['Inside a chip','Transistors']);
    const title=signalTitle(speech,'');
    expect(title).toBe('What is a processor?');
    const art=buildTemplateAss(spec.templates,{sourceStory:true,title,creatorName:'',durationSec:23,panels,speech});
    expect(art).toContain('NISENet');
    expect(art).toContain('CC BY 3.0');
    expect(art).toContain('processor?');
    expect(signalFit(speech,23)).toBeGreaterThan(0);
  });
  it('does not confuse food, casino chips or a rejected time window with electronics',()=>{
    expect(signalPlan([cue('Potato chips by a computer.',6)],20)).toEqual([]);
    expect(signalPlan([cue('Poker chips beside a laptop.',5)],20)).toEqual([]);
    expect(signalPlan([cue('Something about design.',5)],20)).toEqual([]);
    expect(signalPlan([cue('A silicon chip.',18)],20)).toEqual([]);
    expect(signalPlan(speech,23,0)).toEqual([]);
    expect(signalPlan(speech,23,1)).toHaveLength(1);
    expect(signalSound([],false)).toEqual([]);
  });
  it('syncs the air peak to the cut and the latch to the brackets',()=>{
    const panels=signalPlan(speech,23,1).map(s=>s.panel);
    const [hit,air,latch]=signalSound(panels,true);
    expect(hit?.atSec).toBeCloseTo(0.36);
    expect(air!.atSec+0.23).toBeCloseTo(panels[0]!.atSec);
    expect(latch!.atSec+0.05).toBeCloseTo(panels[0]!.atSec+0.61);
    expect(studioSample('POP').readUInt32LE(24)).toBe(48000);
  });
  it('selects a package for dimensions and microscope footage for internal structure',()=>{
    const dimensions=[cue('How big is the chip?',0),cue('The GPU fits in this package.',4)];
    const items=signalPlan(dimensions,20);
    expect(items[0]?.file).toBe('package.webm');
    expect(items[0]?.panel.measure).toBe(true);
    expect(signalTitle([cue('How big is it?',1),cue('A chip contains transistors.',4)],'')).toBe('Inside a microchip');
    expect(signalFit([...speech,cue('Let me explain.',17)],20)).toBeLessThan(0);
  });
});
