import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

function words(text) {
  return text.normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}]+)*/gu) ?? [];
}

// Token edit distance with one row of working storage.
function distance(reference, actual) {
  const row = Array.from({length: actual.length + 1}, (_, i) => i);
  for (const token of reference) {
    let diagonal = row[0]++;
    for (let j = 1; j < row.length; j++) {
      const above = row[j];
      row[j] = Math.min(above + 1, row[j-1] + 1, diagonal + Number(token !== actual[j-1]));
      diagonal = above;
    }
  }
  return row.at(-1);
}

assert.equal(distance(words('one two three'), words('one four')), 2);
assert.equal(distance(words('नमस्ते Olá!'), words('नमस्ते olá')), 0);
assert.equal(distance([], ['added']), 1);

const [, , srt, json] = process.argv;
const blocks = readFileSync(srt, 'utf8').trim().split(/\r?\n\s*\r?\n/);
const reference = words(blocks.map(block => {
  const [index, time, ...lines] = block.split(/\r?\n/);
  assert(/^\d+$/.test(index) && time?.includes('-->') && lines.length, 'Expected numbered SRT');
  return lines.join(' ');
}).join(' '));
assert(reference.length, 'Empty reference');
const { cues, durationSec } = JSON.parse(readFileSync(json, 'utf8'));
assert(Array.isArray(cues) && cues.every(c => typeof c.text === 'string'));
const actual = words(cues.map(c => c.text).join(' '));
const edits = distance(reference, actual);
console.log(JSON.stringify({durationSec, referenceWords: reference.length, actualWords: actual.length,
  edits, werPercent: Number((100 * edits / reference.length).toFixed(2))}));
