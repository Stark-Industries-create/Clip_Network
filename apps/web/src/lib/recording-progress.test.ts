import { describe, expect, it } from 'vitest';
import { recordingProgress } from './recording-progress';

describe('recording progress on library cards', () => {
  it('counts finished clips while clips are being made', () => {
    expect(recordingProgress({ detectionStatus: 'PROCESSING', clips: [
      { executionStatus: 'COMPLETED' }, { executionStatus: 'RUNNING' }, { executionStatus: 'QUEUED' }, { executionStatus: 'COMPLETED' },
    ] })).toEqual({ text: '2 of 4 clips ready', share: 0.5 });
  });

  it('says moments are being found, and nothing once the recording is settled', () => {
    expect(recordingProgress({ detectionStatus: 'DETECTED', analysisStartedAt: '2026-12-12T10:00:00Z' })?.text).toBe('Finding the best moments…');
    // Waiting its turn or held by the plan is not "finding" anything yet.
    expect(recordingProgress({ detectionStatus: 'DETECTED' })).toBeNull();
    expect(recordingProgress({ detectionStatus: 'CLIPPED', clips: [{ executionStatus: 'COMPLETED' }] })).toBeNull();
  });
});
