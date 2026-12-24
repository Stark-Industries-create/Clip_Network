import { STYLE_GROUPS } from '@/lib/run-style';

/** Every built-in look, without "Match each clip", which picks one of the others. */
export const LOOK_COUNT = STYLE_GROUPS.flatMap((group) => group.ids).filter((id) => id !== 'match').length;

export type Look = { id: string; name: string };

/**
 * The strip under the home page's paste box. Each has its example video in /media/looks and the same footage before
 * editing in /media/raw (Pexels, free licence; footage numbers are in scripts/style-previews.mjs).
 */
export const HERO_LOOKS: readonly Look[] = [
  { id: 'viral-pace', name: 'Viral pace' },
  { id: 'podcast-premium', name: 'Podcast premium' },
  { id: 'fitness-coach', name: 'Fitness coach' },
  { id: 'gaming', name: 'Gaming' },
  { id: 'hot-take', name: 'Hot take' },
  { id: 'studio-pulse', name: 'Studio Pulse' },
  { id: 'colour-pop', name: 'Colour Pop' },
];

/** A few looks for each kind of video, for the home page's look browser. */
export const LOOK_KINDS: readonly { kind: string; looks: readonly Look[] }[] = [
  { kind: 'Podcasts', looks: [
    { id: 'studio-signal', name: 'Studio Signal' }, { id: 'interview-cut', name: 'Interview Cut' }, { id: 'night-frame', name: 'Night Frame' },
    { id: 'studio-red', name: 'Studio Red' }, { id: 'street-interview', name: 'Street interview' },
  ] },
  { kind: 'Streams', looks: [
    { id: 'reaction-stream', name: 'Reaction stream' }, { id: 'neon-room', name: 'Neon Room' }, { id: 'high-energy', name: 'High energy' },
    { id: 'comedy', name: 'Comedy' }, { id: 'sports-hype', name: 'Sports hype' },
  ] },
  { kind: 'Business', looks: [
    { id: 'colour-block', name: 'Colour Block' }, { id: 'money-talk', name: 'Money talk' }, { id: 'tech-review', name: 'Tech review' },
    { id: 'number-focus', name: 'Number Focus' }, { id: 'news-explainer', name: 'News explainer' },
  ] },
  { kind: 'Stories', looks: [
    { id: 'cinematic', name: 'Cinematic' }, { id: 'documentary', name: 'Documentary' }, { id: 'food-vlog', name: 'Food and vlog' },
    { id: 'true-crime', name: 'Storytime noir' }, { id: 'motivation', name: 'Motivation' },
  ] },
  { kind: 'Clean', looks: [
    { id: 'clean-minimal', name: 'Clean minimal' }, { id: 'paper-frame', name: 'Paper Frame' }, { id: 'serif-accent', name: 'Serif accent' },
    { id: 'soft-pill', name: 'Soft Pill' }, { id: 'editorial-italic', name: 'Editorial italic' },
  ] },
];
