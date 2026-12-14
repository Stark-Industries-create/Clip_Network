/** One editorial check from the clip's last render (the API's `editReview`, made by reviewEdit in clip-engine). */
export interface EditCheck {
  id: 'HOOK' | 'FRAMING' | 'VISUAL_CHANGE' | 'ENDING' | 'CAPTION_PACE' | 'LOUDNESS' | 'DEAD_PICTURE' | 'SAFE_ZONE';
  ok: boolean;
  detail: string;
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
};

/** Viewer order: what they meet first comes first. The last three are measured on the finished video. */
const ORDER: EditCheck['id'][] = ['HOOK', 'FRAMING', 'VISUAL_CHANGE', 'CAPTION_PACE', 'ENDING', 'DEAD_PICTURE', 'SAFE_ZONE', 'LOUDNESS'];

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
  const missing = ORDER.filter((id) => !ordered.some((check) => check.id === id)).map((id) => LABELS[id]);
  const open = ordered.filter((check) => !check.ok).length;
  const coverage = `${ordered.length}/${ORDER.length} checked`;
  const summary = open ? `${open} to review · ${coverage}` : missing.length ? coverage : `${ORDER.length}/${ORDER.length} passed`;
  return { ordered, missing, open, summary };
}
