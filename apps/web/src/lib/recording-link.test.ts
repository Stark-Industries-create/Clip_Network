import { describe, expect, it } from 'vitest';
import { momentsLabel, recordingHref } from './recording-link';

describe('recordingHref', () => {
  it('opens a channel recording where its moments are picked', () => {
    expect(recordingHref({ id: 'a', detectionSource: 'CHANNEL_FEED_SCAN', momentsCount: 12 })).toBe('/clips/new/video/a');
    expect(recordingHref({ id: 'a' })).toBe('/clips/new/video/a');
  });
  it('opens a pasted link or an upload on its progress page, unless it has moments to pick', () => {
    expect(recordingHref({ id: 'b', detectionSource: 'PASTED_REPLAY' })).toBe('/replays/b');
    expect(recordingHref({ id: 'b', detectionSource: 'UPLOAD', momentsCount: 0 })).toBe('/replays/b');
    expect(recordingHref({ id: 'b', detectionSource: 'UPLOAD', momentsCount: 3 })).toBe('/clips/new/video/b');
  });
});

describe('momentsLabel', () => {
  it('says what is ready, then what is left', () => {
    expect(momentsLabel({ id: 'a', momentsCount: 1 })).toBe('1 moment ready to pick');
    expect(momentsLabel({ id: 'a', momentsCount: 11, clips: [{}] })).toBe('11 moments left');
    expect(momentsLabel({ id: 'a', momentsCount: 0 })).toBeNull();
  });
});
