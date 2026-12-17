import { apiRequest, type PublishPost } from '@/lib/saas-types';

/**
 * Sends one post out now: "Publish" on an approved post and "Try again" on a failed one, in the list and on the
 * calendar. A TikTok post goes to the creator's TikTok inbox unless the app may post there directly; the server
 * decides that, and ignores the flag for every other account.
 */
export async function publishNow(token: string, post: { id: string; platform: string }): Promise<{ ok: boolean; message: string }> {
  const sendTikTokDraft = post.platform === 'TIKTOK';
  const res = await apiRequest<PublishPost>(`/api/v1/publish-queue/${post.id}/publish`, { method: 'POST', token, body: { sendTikTokDraft } });
  if (!res.ok) return { ok: false, message: typeof res.json.error === 'string' ? res.json.error : 'Could not post this clip. Try again.' };
  if (res.json.data?.status !== 'SUBMITTED') return { ok: true, message: 'Posted.' };
  // Only a post waiting in the TikTok inbox carries a note; one posted directly just has to be confirmed.
  return { ok: true, message: sendTikTokDraft && res.json.data.errorMessage ?'Draft submitted. Finish the post in your TikTok inbox.' : 'Sent. Waiting for the platform to confirm the post.' };
}
