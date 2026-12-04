import { headers } from 'next/headers';
import { jsonLdString } from '@/lib/site-content';

/**
 * Structured data for search and answer engines, carrying this request's CSP nonce. Server component.
 * Browsers hide a nonce from the DOM once the page loads (it reads back as ""), so hydration would report a
 * mismatch on every page; the warning is suppressed for this element only.
 */
export async function JsonLd({ data }: { data: unknown }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: jsonLdString(data) }} />
  );
}
