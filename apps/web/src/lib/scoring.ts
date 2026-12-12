/**
 * Copied from packages/shared/src/scoring.ts (the web app does not import the shared package); keep the
 * two in step.
 */
export const DURATION_PRESETS = ['AUTO', '15', '30', '45', '60', '90', '120', 'CUSTOM'] as const;
export type DurationPreset = (typeof DURATION_PRESETS)[number];

export const DURATION_PRESET_LABELS: Record<DurationPreset, string> = {
  AUTO: 'Automatic (about 8–60 seconds, follows the moment)',
  15: 'About 15 seconds',
  30: 'About 30 seconds',
  45: 'About 45 seconds',
  60: 'About 1 minute',
  90: 'About 1½ minutes',
  120: 'About 2 minutes',
  CUSTOM: 'Custom range',
};

// Keep in step with packages/shared/src/scoring.ts: the API rejects a weights object with other keys.
export const SCORE_DIMENSIONS = [
  'hook', 'entertainment', 'information', 'emotion', 'context', 'audience', 'story', 'shareability', 'reaction', 'visual', 'topic', 'campaign', 'duration',
] as const;
export type ScoreDimension = (typeof SCORE_DIMENSIONS)[number];
export type ScoreWeights = Record<ScoreDimension, number>;
/** Scored only when the ranking model is set up. */
export const MODEL_SCORED_DIMENSIONS: readonly ScoreDimension[] = [
  'hook', 'entertainment', 'information', 'emotion', 'context', 'audience', 'story', 'shareability', 'reaction', 'visual',
];

export const SCORE_DIMENSION_LABELS: Record<ScoreDimension, { label: string; help: string }> = {
  hook: { label: 'Strong opening', help: 'The first seconds make people stay.' },
  entertainment: { label: 'Entertaining', help: 'Funny, exciting or dramatic.' },
  information: { label: 'Useful', help: 'Teaches something or shares a fact.' },
  emotion: { label: 'Emotional', help: 'A strong reaction or feeling.' },
  context: { label: 'Makes sense alone', help: 'Understandable without the rest of the recording.' },
  audience: { label: 'Fits the audience', help: 'Suits the creator\'s usual viewers.' },
  story: { label: 'Complete story', help: 'Has a setup and a payoff; it ends satisfyingly.' },
  shareability: { label: 'Shareable', help: 'Something people would send to a friend.' },
  reaction: { label: 'Audience reaction', help: 'Laughter, cheering, chat or replays show people reacted.' },
  visual: { label: 'Visual', help: 'Worth watching, not only hearing.' },
  topic: { label: 'On topic', help: 'Mentions the creator\'s required topics.' },
  campaign: { label: 'Campaign fit', help: 'Mentions what active campaigns ask for.' },
  duration: { label: 'Right length', help: 'Close to the length you chose.' },
};

export const DEFAULT_SCORE_WEIGHTS: ScoreWeights = {
  hook: 3, entertainment: 2, information: 2, emotion: 2, context: 2, audience: 1, story: 3, shareability: 2, reaction: 2, visual: 1,
  topic: 1, campaign: 1, duration: 1,
};

export const HIGHLIGHT_CATEGORY_LABELS: Record<string, string> = {
  FUNNY: 'Funny moment', REACTION: 'Big reaction', INSIGHT: 'Insight', STORY: 'Story', HOT_TAKE: 'Hot take',
  EMOTIONAL: 'Emotional', TUTORIAL: 'How-to', GAMEPLAY: 'Gameplay', ANNOUNCEMENT: 'Announcement', OTHER: 'Other',
};
