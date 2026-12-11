import { ImageResponse } from 'next/og';
import { BRAND_MARK_LIME } from '@/components/seo/brand-mark';

export const alt = 'Clip Network: turn streams, podcasts and long videos into short clips';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

/** The link preview card for every page: the landing hero's poster type, lime on near-black. */
export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', background: '#0a0a0a', color: '#fafafa', padding: '72px 80px', fontFamily: 'sans-serif' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 18, fontSize: 34, fontWeight: 700 }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- ImageResponse renders plain <img> only */}
          <img src={BRAND_MARK_LIME} width={56} height={56} alt="" />
          Clip Network
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', fontSize: 80, fontWeight: 900, lineHeight: 0.95, textTransform: 'uppercase', letterSpacing: -2 }}>
          <span>Streams in. Clips out.</span>
          <span style={{ display: 'flex', marginTop: 8 }}>
            <span style={{ background: '#bff910', color: '#0a0a0a', padding: '0 14px' }}>Posted everywhere.</span>
          </span>
        </div>
        <div style={{ display: 'flex', fontSize: 28, color: '#a3a3a3' }}>
          Captioned short clips from Twitch, YouTube and Kick, posted to TikTok, Shorts and Reels.
        </div>
      </div>
    ),
    size,
  );
}
