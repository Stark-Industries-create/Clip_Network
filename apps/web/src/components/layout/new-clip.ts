/** Pages that are themselves where a clip is started, so the header's New clip would only point back at them. */
const STARTS_A_CLIP = ['/dashboard', '/clips/new', '/replays/new', '/onboarding'];

/**
 * Whether the header shows its New clip button: on every app page for people who can make clips, except the pages
 * where a clip is already being started. One button in one place, so starting a clip never has to be looked for.
 */
export function showsNewClip(pathname: string, permissions: readonly string[]): boolean {
  if (!permissions.includes('clip.review') || !permissions.includes('clip.edit')) return false;
  return !STARTS_A_CLIP.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}
