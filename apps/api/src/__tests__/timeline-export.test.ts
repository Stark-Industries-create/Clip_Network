import { describe, expect, it } from 'vitest';
import { buildSrt, buildTimelineXml, cuesFromAss, exportFileStem } from '../engines/editing/timeline-export.js';

describe('timeline export', () => {
  it('cuts each kept part from the source and butts them end to end', () => {
    const xml = buildTimelineXml({
      name: 'Q&A <live>', width: 1080, height: 1920, sourceFileName: 'q-a-source.mp4', clipInSec: 10,
      parts: [{ startSec: 0, endSec: 2 }, { startSec: 3, endSec: 4.5 }],
    });
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="5">')).toBe(true);
    expect(xml).toContain('<name>Q&amp;A &lt;live&gt;</name>');
    // Part one: source 10-12 s at 30 fps, timeline 0-60. Part two: source 13-14.5 s, timeline 60-105.
    expect(xml).toContain('<clipitem id="video-1"><name>Q&amp;A &lt;live&gt;</name><enabled>TRUE</enabled><duration>435</duration>');
    expect(xml).toContain('<start>0</start><end>60</end><in>300</in><out>360</out>');
    expect(xml).toContain('<start>60</start><end>105</end><in>390</in><out>435</out>');
    expect(xml).toContain('<sequence id="clip-sequence"><name>Q&amp;A &lt;live&gt;</name><duration>105</duration>');
    expect(xml.match(/<pathurl>/g)).toHaveLength(1);
    expect(xml.match(/<clipitem /g)).toHaveLength(4);
    expect(xml).toContain('<width>1080</width><height>1920</height><pixelaspectratio>square</pixelaspectratio>');
  });

  it('writes captions as SubRip', () => {
    expect(buildSrt([
      { startSec: 0, endSec: 1.25, text: 'Hello there' },
      { startSec: 1.25, endSec: 1.25, text: 'empty' },
      { startSec: 61.5, endSec: 3725.004, text: ' Late line ' },
    ])).toBe('1\n00:00:00,000 --> 00:00:01,250\nHello there\n\n2\n00:01:01,500 --> 01:02:05,004\nLate line\n');
  });

  it('reads burned-in captions when no word timings are stored', () => {
    const ass = ['[Events]',
      String.raw`Dialogue: 0,0:00:00.03,0:00:00.73,ClipCaption,,0,0,420,,{\kf56}OKAY, {\kf14}THANK`,
      'Dialogue: 0,0:00:00.73,0:00:01.20,ClipCaption,,0,0,420,,OKAY, THANK',
      String.raw`Dialogue: 0,0:00:03.58,0:00:05.93,ClipCaption,,0,0,420,,{\kf44}HUNDRED, POINTS\NWHILE`,
      'Dialogue: 3,0:00:01.00,0:00:02.00,TextCard,,0,0,0,,Hook title'].join('\r\n');
    expect(cuesFromAss(ass)).toEqual([
      { startSec: 0.03, endSec: 1.2, text: 'OKAY, THANK' },
      { startSec: 3.58, endSec: 5.93, text: 'HUNDRED, POINTS WHILE' },
    ]);
  });

  it('makes safe file names', () => {
    expect(exportFileStem('Café: the "BIG" win!')).toBe('cafe-the-big-win');
    expect(exportFileStem('???')).toBe('clip');
  });
});
