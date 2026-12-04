import { ImageResponse } from 'next/og';
import { BRAND_MARK_LIME } from './brand-mark';

export const OG_SIZE = { width: 1200, height: 630 };

/** A link preview card in the site's look (poster type, lime on near-black) for one page: its label and headline. */
export function ogCard(label: string, title: string) {
  const fontSize = title.length > 48 ? 72 : title.length > 30 ? 84 : 96;
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', background: '#0a0a0a', color: '#fafafa', padding: '72px 80px', fontFamily: 'sans-serif' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 18, fontSize: 34, fontWeight: 700 }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- ImageResponse renders plain <img> only */}
            <img src={BRAND_MARK_LIME} width={56} height={56} alt="" />
            Clip Network
          </div>
          <div style={{ display: 'flex', fontSize: 26, color: '#0a0a0a', background: '#bff910', padding: '6px 16px', textTransform: 'uppercase', letterSpacing: 2 }}>{label}</div>
        </div>
        <div style={{ display: 'flex', fontSize, fontWeight: 900, lineHeight: 0.98, textTransform: 'uppercase', letterSpacing: -2, maxWidth: 1040 }}>{title}</div>
        <div style={{ display: 'flex', fontSize: 28, color: '#a3a3a3' }}>clipnetwork.io</div>
      </div>
    ),
    OG_SIZE,
  );
}
