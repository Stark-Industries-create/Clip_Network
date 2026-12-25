/**
 * Every refusal because of the plan (HTTP 402) ends in one place: apiRequest reports it here and the app shell opens the
 * upgrade question (components/UpgradePrompt.tsx), whatever button was pressed.
 */
let listener: ((message: string) => void) | null = null;
let last: { message: string; at: number } | null = null;

export function onPlanLimit(show: (message: string) => void) {
  listener = show;
  return () => { if (listener === show) listener = null; };
}

export function reportPlanLimit(message: string, now = Date.now()) {
  if (!listener) return;
  last = { message, at: now };
  listener(message);
}

/** Whether the upgrade question is already saying this, so the page's own error toast would only repeat it. */
export const saidByUpgradePrompt = (message: string, now = Date.now()) => last !== null && last.message === message && now - last.at < 3000;
