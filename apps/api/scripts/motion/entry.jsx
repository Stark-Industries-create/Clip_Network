import React from 'react';
import { AbsoluteFill, Composition, registerRoot, useCurrentFrame, spring } from 'remotion';

function Quote({ words, focus }) {
  const frame = useCurrentFrame();
  const rise = delay => spring({ fps: 30, frame: frame - delay, config: { damping: 17, stiffness: 160 } });
  const amount = rise(0);
  const length = words.map(w => w.text).join(' ').length;
  const size = Math.min(100, Math.floor(520 / Math.sqrt(length)), Math.floor(790 / Math.max(...words.map(w => w.text.length))));
  return <AbsoluteFill style={{background:'radial-gradient(ellipse at 5% 100%, #521426, #16121e 55%, #0b0c10)',color:'#fff9ea',fontFamily:'Arial, sans-serif'}}>
    <svg width="960" height="540" style={{position:'absolute'}}>
      {Array.from({length:18}, (_,i) => <circle key={i} cx={870+frame*.4} cy={510} r={i*32+frame*.35}
        stroke="#ff536b" strokeOpacity={.16} fill="none" />)}
      <path d="M65 82H895" stroke="#ffffff40" strokeWidth="2" />
      <path d="M65 82H895" stroke="#ff304d" strokeWidth="5" strokeDasharray={830} strokeDashoffset={830*(1-amount)} />
    </svg>
    <div style={{position:'absolute',left:60,top:95,font:'bold 108px Georgia',color:'#ff304d',opacity:amount}}>“</div>
    <div style={{position:'absolute',left:68,right:68,top:145,bottom:60,display:'flex',alignContent:'center',flexWrap:'wrap',gap:'8px 20px',fontSize:size,fontWeight:800,letterSpacing:-2,lineHeight:1.08}}>
      {words.map(({text,at}, i) => {
        const enter=rise(i*1.4);
        const lit=rise(at);
        return <span key={i} style={{opacity:enter*(frame>=at ? 1 : .54),transform:'translateY('+(1-enter)*42+'px)',
          position:'relative',whiteSpace:'nowrap'}}>
          {i===focus && <span style={{position:'absolute',inset:'0 -6px',background:'#e91c41',transformOrigin:'left',transform:'scaleX('+lit+')'}}/>}
          <span style={{position:'relative'}}>{text}</span>
        </span>;
      })}
    </div>
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="Quote" component={Quote} width={960} height={540} fps={30}
  durationInFrames={108} defaultProps={{words:[],focus:0}}/>);
