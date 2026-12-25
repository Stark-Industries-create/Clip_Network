/**
 * The upgrade question asked once, when someone on Free has just watched one of their clips to the end: the moment they
 * know what the product does. The clip and recording pages report it here; components/UpgradePrompt.tsx asks.
 */
type OfferWorkspace = { id: string; planTier: string; limitsRestricted?: boolean };

let listener: (() => void) | null = null;

export function onClipWatched(show: () => void) {
  listener = show;
  return () => { if (listener === show) listener = null; };
}

const keyOf = (workspaceId: string) => `cn.clipOffer.${workspaceId}`;

export function clipWatched(workspace: OfferWorkspace | null | undefined) {
  if (!listener || !workspace || workspace.planTier !== 'FREE' || workspace.limitsRestricted) return;
  try {
    if (window.localStorage.getItem(keyOf(workspace.id))) return;
    window.localStorage.setItem(keyOf(workspace.id), '1');
  } catch {
    // Without storage it would ask after every clip, so it does not ask at all.
    return;
  }
  listener();
}
