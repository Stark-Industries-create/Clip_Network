import { ogCard, OG_SIZE } from '@/components/seo/OgCard';

export const alt = 'Clip Network guides';
export const size = OG_SIZE;
export const contentType = 'image/png';

export default function Image() {
  return ogCard('Guides', 'Stream clipping, explained.');
}
