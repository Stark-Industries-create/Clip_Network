/** A link that opens the video at this moment. Works for watch?v=, youtu.be/ and any link with or without a query. */
export function watchAt(videoUrl: string, startSec: number) {
  const seconds = `${Math.max(0, Math.floor(startSec))}s`;
  try {
    const link = new URL(videoUrl);
    link.searchParams.set('t', seconds);
    return link.toString();
  } catch {
    return `${videoUrl}${videoUrl.includes('?') ? '&' : '?'}t=${seconds}`;
  }
}
