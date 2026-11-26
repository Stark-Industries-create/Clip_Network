/**
 * Copied from packages/shared/src/scoring.ts (the web app does not import the shared package); keep the
 * two in step.
 */
export const DURATION_PRESETS = ['AUTO', '15', '30', '45', '60', '90', '120', 'CUSTOM'] as const;
export type DurationPreset = (typeof DURATION_PRESETS)[number];

export const DURATION_PRESET_LABELS: Record<DurationPreset, string> = {
  AUTO: 'Automatic (about 12–45 seconds)',
  15: 'About 15 seconds',
  30: 'About 30 seconds',
  45: 'About 45 seconds',
  60: 'About 1 minute',
  90: 'About 1½ minutes',
  120: 'About 2 minutes',
  CUSTOM: 'Custom range',
};

export const SCORE_DIMENSIONS = ['hook', 'entertainment', 'information', 'emotion', 'context', 'audience', 'topic', 'campaign', 'duration'] as const;
export type ScoreDimension = (typeof SCORE_DIMENSIONS)[number];
export type ScoreWeights = Record<ScoreDimension, number>;
/** Scored only when the ranking model is set up. */
export const MODEL_SCORED_DIMENSIONS: readonly ScoreDimension[] = ['hook', 'entertainment', 'information', 'emotion', 'context', 'audience'];

export const SCORE_DIMENSION_LABELS: Record<ScoreDimension, { label: string; help: string }> = {
  hook: { label: 'Strong opening', help: 'The first seconds make people stay.' },
  entertainment: { label: 'Entertaining', help: 'Funny, exciting or dramatic.' },
  information: { label: 'Useful', help: 'Teaches something or shares a fact.' },
  emotion: { label: 'Emotional', help: 'A strong reaction or feeling.' },
  context: { label: 'Makes sense alone', help: 'Understandable without the rest of the recording.' },
  audience: { label: 'Fits the audience', help: 'Suits the creator\'s usual viewers.' },
  topic: { label: 'On topic', help: 'Mentions the creator\'s required topics.' },
  campaign: { label: 'Campaign fit', help: 'Mentions what active campaigns ask for.' },
  duration: { label: 'Right length', help: 'Close to the length you chose.' },
};

export const DEFAULT_SCORE_WEIGHTS: ScoreWeights = {
  hook: 3, entertainment: 2, information: 2, emotion: 2, context: 2, audience: 1, topic: 1, campaign: 1, duration: 1,
};

export const HIGHLIGHT_CATEGORY_LABELS: Record<string, string> = {
  FUNNY: 'Funny moment', REACTION: 'Big reaction', INSIGHT: 'Insight', STORY: 'Story', HOT_TAKE: 'Hot take',
  EMOTIONAL: 'Emotional', TUTORIAL: 'How-to', GAMEPLAY: 'Gameplay', ANNOUNCEMENT: 'Announcement', OTHER: 'Other',
};
