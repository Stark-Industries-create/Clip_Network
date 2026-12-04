import { ogCard, OG_SIZE } from '@/components/seo/OgCard';
import { landingPage } from '@/lib/seo-content';

export const alt = 'Clip Network';
export const size = OG_SIZE;
export const contentType = 'image/png';

export default async function Image({ params }: { params: Promise<{ topic: string }> }) {
  const page = landingPage(`/${(await params).topic}`);
  return ogCard(page?.label ?? 'Clip Network', page?.h1 ?? 'Streams in. Clips out.');
}
