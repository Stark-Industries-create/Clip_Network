import type { Metadata } from 'next';
import { SharedClipView } from '@/components/share/SharedClipView';
import { API_BASE } from '@/lib/saas-types';

type Props = { params: Promise<{ token: string }> };

/**
 * The clip's title for the tab and link previews. Asked for on the server; if the API cannot be reached from
 * here or the link is off, the page still renders and the title stays generic.
 */
async function sharedTitle(token: string): Promise<string | null> {
  try {
    const res = await fetch(`${API_BASE}/api/v1/share/${encodeURIComponent(token)}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { title?: unknown } };
    return typeof json.data?.title === 'string' ? json.data.title : null;
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const title = await sharedTitle((await params).token);
  return {
    // Absolute, so the root layout's "%s · Clip Network" template does not add the name twice.
    title: { absolute: title ? `${title} · Clip Network` : 'Shared clip · Clip Network' },
    robots: { index: false, follow: false },
  };
}

export default async function SharedClipPage({ params }: Props) {
  return <SharedClipView token={(await params).token} />;
}
