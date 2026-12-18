import type { Metadata } from 'next';
import { ReviewLinkView } from '@/components/share/ReviewLinkView';

type Props = { params: Promise<{ token: string }> };

export const metadata: Metadata = {
  // Absolute, so the root layout's "%s · Clip Network" template does not add the name twice.
  title: { absolute: 'Clip for approval · Clip Network' },
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

/** A client's approval page, opened from a link without an account (components/share/ReviewLinkView). */
export default async function ReviewLinkPage({ params }: Props) {
  return <ReviewLinkView token={(await params).token} />;
}
