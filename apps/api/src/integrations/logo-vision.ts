/**
 * Logo detection on sampled frames of a rendered clip, with any vision model behind an OpenAI-compatible
 * `POST /chat/completions` API (for example GPT-4o-mini, Gemini's OpenAI endpoint or a self-hosted model).
 * Needs LOGO_VISION_URL (HTTPS), LOGO_VISION_API_KEY and LOGO_VISION_MODEL. Without them logos stay a
 * check for a person, as before. Only still frames are sent, never audio or the transcript.
 */

export interface LogoVisionConfig { baseUrl: string; apiKey: string; model: string }
export interface SeenLogo { name: string; atSec: number }

export function getLogoVisionConfig(env: NodeJS.ProcessEnv = process.env): LogoVisionConfig | null {
  const baseUrl = env['LOGO_VISION_URL']?.trim();
  const apiKey = env['LOGO_VISION_API_KEY']?.trim();
  const model = env['LOGO_VISION_MODEL']?.trim();
  if (!baseUrl || !apiKey || !model) return null;
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return { baseUrl: url.href.replace(/\/$/, ''), apiKey, model };
  } catch {
    return null;
  }
}

/** Reads the model's answer: `{ "logos": [{ "name": "...", "frame": 2 }] }`; anything else counts as unreadable. */
export function parseLogoAnswer(content: string, frameTimes: readonly number[]): SeenLogo[] | null {
  const json = /\{[\s\S]*\}/.exec(content)?.[0];
  if (!json) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { return null; }
  const logos = (parsed as { logos?: unknown }).logos;
  if (!Array.isArray(logos)) return null;
  const out: SeenLogo[] = [];
  for (const item of logos.slice(0, 20)) {
    const name = typeof (item as { name?: unknown }).name === 'string' ? (item as { name: string }).name.trim().slice(0, 80) : '';
    const frame = Number((item as { frame?: unknown }).frame);
    if (!name || !Number.isInteger(frame) || frame < 1 || frame > frameTimes.length) continue;
    out.push({ name, atSec: frameTimes[frame - 1]! });
  }
  return out;
}

/**
 * Asks the model which brand logos are visible in the frames (JPEG bytes, in time order). `watchFor`
 * names logos campaigns care about, so the model checks for those by name. Returns null when the
 * model gave no usable answer.
 */
export async function detectLogos(
  config: LogoVisionConfig, frames: readonly { atSec: number; jpeg: Buffer }[], watchFor: readonly string[], fetcher: typeof fetch = fetch,
): Promise<SeenLogo[] | null> {
  if (!frames.length) return [];
  const names = watchFor.length ? ` Pay special attention to these brands: ${watchFor.slice(0, 20).map((name) => JSON.stringify(name)).join(', ')}.` : '';
  const content: unknown[] = [{
    type: 'text',
    text: `These are ${frames.length} frames from a short video, numbered in order from 1. List every company or brand logo or ` +
      `wordmark that is clearly visible (not text that merely mentions a brand).${names} Answer only with JSON: ` +
      '{"logos":[{"name":"Brand","frame":1}]}. Use {"logos":[]} when there are none.',
  }];
  for (const frame of frames) content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${frame.jpeg.toString('base64')}` } });
  const res = await fetcher(`${config.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: config.model, temperature: 0, messages: [{ role: 'user', content }] }),
    redirect: 'error', signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Logo check failed (HTTP ${res.status})`);
  const body = await res.json() as { choices?: { message?: { content?: string } }[] };
  return parseLogoAnswer(body.choices?.[0]?.message?.content ?? '', frames.map((frame) => frame.atSec));
}
