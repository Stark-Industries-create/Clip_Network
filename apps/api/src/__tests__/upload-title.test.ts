import { describe, expect, it } from 'vitest';
import { uploadTitle } from '../engines/editing/replays.js';

describe('uploaded video titles', () => {
  it('names an upload after its file, without the extension', () => {
    expect(uploadTitle('Europa_Clipper_launch.mp4')).toBe('Europa Clipper launch');
    expect(uploadTitle('  stream   highlights.MOV ')).toBe('stream highlights');
  });

  it('falls back to a plain title for an empty or missing name', () => {
    expect(uploadTitle('.mp4')).toBe('Uploaded video');
    expect(uploadTitle(undefined)).toBe('Uploaded video');
    expect(uploadTitle(42)).toBe('Uploaded video');
  });

  it('keeps titles to 200 characters', () => {
    expect(uploadTitle(`${'a'.repeat(300)}.mp4`)).toHaveLength(200);
  });
});
