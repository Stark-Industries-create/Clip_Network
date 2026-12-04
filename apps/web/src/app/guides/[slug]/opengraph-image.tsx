import { ogCard, OG_SIZE } from '@/components/seo/OgCard';
import { guide } from '@/lib/seo-content';

export const alt = 'Clip Network guide';
export const size = OG_SIZE;
export const contentType = 'image/png';

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const g = guide((await params).slug);
  return ogCard('Guide', g?.h1 ?? 'Guides');
}
