/** One editorial check from the clip's last render (the API's `editReview`, made by reviewEdit in clip-engine). */
export interface EditCheck {
  id: 'HOOK' | 'FRAMING' | 'VISUAL_CHANGE' | 'ENDING' | 'CAPTION_PACE' | 'LOUDNESS' | 'DEAD_PICTURE' | 'SAFE_ZONE' | 'MUSIC_LEVEL';
  ok: boolean;
  detail: string;
}

/** The API's `checkFixes`: what "Fix these" changes, and the flagged checks it leaves to a person. */
export interface CheckFixes {
  fixes: { id: EditCheck['id']; change: string }[];
  skipped: { id: EditCheck['id']; reason: string }[];
}

/** The fixes from the API, or null when missing or not the shape this page knows. */
export function readCheckFixes(value: unknown): CheckFixes | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<CheckFixes>;
  if (!Array.isArray(raw.fixes) || !Array.isArray(raw.skipped)) return null;
  const known = (id: unknown): id is EditCheck['id'] => typeof id === 'string' && id in LABELS;
  return {
    fixes: raw.fixes.filter((fix) => known(fix?.id) && typeof fix.change === 'string'),
    skipped: raw.skipped.filter((skip) => known(skip?.id) && typeof skip.reason === 'string'),
  };
}

const LABELS: Record<EditCheck['id'], string> = {
  HOOK: 'Opening',
  FRAMING: 'Framing',
  VISUAL_CHANGE: 'Picture changes',
  ENDING: 'Ending',
  CAPTION_PACE: 'Caption pace',
  DEAD_PICTURE: 'Moving picture',
  SAFE_ZONE: 'Caption placement',
  LOUDNESS: 'Sound level',
  MUSIC_LEVEL: 'Music level',
};

/** Viewer order: what they meet first comes first. The last four are measured on the finished video. */
const ORDER: EditCheck['id'][] = ['HOOK', 'FRAMING', 'VISUAL_CHANGE', 'CAPTION_PACE', 'ENDING', 'DEAD_PICTURE', 'SAFE_ZONE', 'LOUDNESS', 'MUSIC_LEVEL'];
/** Checks only some clips have: the music level exists only with a music bed, so its absence is not a gap. */
const OPTIONAL: ReadonlySet<EditCheck['id']> = new Set(['MUSIC_LEVEL']);

/** The checks with their labels, things to look at first and then in viewer order; unknown kinds are left out. */
export function orderEditChecks(checks: readonly EditCheck[]): (EditCheck & { label: string })[] {
  const unique = new Map<EditCheck['id'], EditCheck>();
  for (const check of checks) {
    if (!check || !ORDER.includes(check.id) || typeof check.ok !== 'boolean' || typeof check.detail !== 'string') continue;
    if (!unique.has(check.id) || !check.ok) unique.set(check.id, check);
  }
  return [...unique.values()]
    .map((check) => ({ ...check, label: LABELS[check.id] }))
    .sort((a, b) => Number(a.ok) - Number(b.ok) || ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
}

/** Missing measurements are unknown. Only a complete review can pass. */
export function summarizeEditChecks(checks: readonly EditCheck[]) {
  const ordered = orderEditChecks(checks);
  const expected = ORDER.filter((id) => !OPTIONAL.has(id) || ordered.some((check) => check.id === id));
  const missing = expected.filter((id) => !ordered.some((check) => check.id === id)).map((id) => LABELS[id]);
  const open = ordered.filter((check) => !check.ok).length;
  const coverage = `${ordered.length}/${expected.length} checked`;
  const summary = open ? `${open} to review · ${coverage}` : missing.length ? coverage : `${expected.length}/${expected.length} passed`;
  return { ordered, missing, open, summary };
}
