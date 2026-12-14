/** One editorial check from the clip's last render (the API's `editReview`, made by reviewEdit in clip-engine). */
export interface EditCheck {
  id: 'HOOK' | 'FRAMING' | 'VISUAL_CHANGE' | 'ENDING' | 'CAPTION_PACE';
  ok: boolean;
  detail: string;
}

const LABELS: Record<EditCheck['id'], string> = {
  HOOK: 'Opening',
  FRAMING: 'Framing',
  VISUAL_CHANGE: 'Picture changes',
  ENDING: 'Ending',
  CAPTION_PACE: 'Caption pace',
};

/** Viewer order: what they meet first comes first. */
const ORDER: EditCheck['id'][] = ['HOOK', 'FRAMING', 'VISUAL_CHANGE', 'CAPTION_PACE', 'ENDING'];

/** The checks with their labels, things to look at first and then in viewer order; unknown kinds are left out. */
export function orderEditChecks(checks: readonly EditCheck[]): (EditCheck & { label: string })[] {
  return checks
    .filter((check) => check.id in LABELS)
    .map((check) => ({ ...check, label: LABELS[check.id] }))
    .sort((a, b) => Number(a.ok) - Number(b.ok) || ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
}
