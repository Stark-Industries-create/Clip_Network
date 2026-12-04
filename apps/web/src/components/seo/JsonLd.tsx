import { headers } from 'next/headers';
import { jsonLdString } from '@/lib/site-content';

/** Structured data for search and answer engines, carrying this request's CSP nonce. Server component. */
export async function JsonLd({ data }: { data: unknown }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return <script type="application/ld+json" nonce={nonce} dangerouslySetInnerHTML={{ __html: jsonLdString(data) }} />;
}
