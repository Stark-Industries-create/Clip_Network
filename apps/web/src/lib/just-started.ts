import type { ReplayStatus } from './replay-page';

/**
 * A recording asked for a moment ago, as the screen that started it already knows it. Its own page shows this at once
 * and replaces it with the server's answer, instead of an empty frame.
 */
let started: ReplayStatus | null = null;

export function rememberStarted(video: Pick<ReplayStatus['video'], 'id' | 'title' | 'thumbnailUrl' | 'videoUrl' | 'durationSec' | 'segment'>,
  creator: ReplayStatus['creator'], embed: ReplayStatus['embed'] = null) {
  started = {
    video: { ...video, detectionStatus: 'DETECTED', analysisProgress: null, automationError: null, planHold: null },
    creator, clips: [], firstReadyClipId: null, embed, draftMoments: [],
  };
}

export const justStarted = (id: string | undefined): ReplayStatus | null => (started && started.video.id === id ? started : null);
