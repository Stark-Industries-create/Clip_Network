import type { Metadata } from 'next';
import { JsonLd } from '@/components/seo/JsonLd';
import { BILLING_FAQ, faqPageJsonLd } from '@/lib/site-content';

export const metadata: Metadata = {
  title: 'Pricing',
  description: 'Clip Network plans: start free with 10 stream clips a month, then upgrade for more clips, creators and social accounts. Approval before posting is on every plan.',
  alternates: { canonical: '/pricing' },
};

export default function PricingLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <JsonLd data={faqPageJsonLd(BILLING_FAQ)} />
      {children}
    </>
  );
}
