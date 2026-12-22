'use client';

import React, { useState } from 'react';
import { Zap } from 'lucide-react';
import { BrandLogo, type Brand } from '@/components/home/BrandLogo';
import { cn } from '@/lib/utils';
import { useSharpImage } from '@/lib/thumbnails';

/** A platform's profile photo, or the name's initials when there is none or it fails to load. */
export function ProfilePhoto({ src, name, size = 36, className }: { src?: string | null; name: string; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  const initials = name.replace(/^@/, '').split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || '?';
  const style = { width: size, height: size };
  if (src && !failed) {
    return (
      // Platform CDNs serve these images directly; they are not optimized through Next.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={src} alt="" width={size} height={size} style={style} loading="lazy" referrerPolicy="no-referrer"
        onError={() => setFailed(true)} className={cn('shrink-0 rounded-full bg-muted object-cover', className)} />
    );
  }
  return (
    <span aria-hidden="true" style={{ ...style, fontSize: Math.max(10, size * 0.38) }}
      className={cn('inline-flex shrink-0 items-center justify-center rounded-full bg-primary/15 font-semibold text-primary', className)}>
      {initials}
    </span>
  );
}

const PLATFORM_BRANDS: Record<string, Brand> = {
  YOUTUBE: 'youtube', YOUTUBE_SHORTS: 'youtube', TWITCH: 'twitch', KICK: 'kick',
  INSTAGRAM_REELS: 'instagram', FACEBOOK_REELS: 'facebook', TIKTOK: 'tiktok', X: 'x',
};

/** The platform's real mark, for labelling channels and destinations. It takes the text colour (Instagram keeps its gradient). */
export function PlatformIcon({ platform, className }: { platform: string; className?: string }) {
  const brand = PLATFORM_BRANDS[platform];
  if (!brand) return <Zap className={cn('h-3.5 w-3.5', className)} aria-hidden="true" />;
  return <BrandLogo brand={brand} className={cn('h-3.5 w-3.5', className)} />;
}

/**
 * A recording or clip thumbnail with a neutral placeholder when the platform gave none. `fallback`, when given,
 * replaces that placeholder, so a caller can try another image (or show something useful) when this one is missing
 * or fails to load. Callers that leave it out get the same placeholder as before.
 */
export function Thumbnail({ src: original, className, fallback }: { src?: string | null; className?: string; fallback?: React.ReactNode }) {
  // The platform's size that fits this box (useSharpImage steps down when it is missing).
  const { ref, src, failed, onError, onLoad } = useSharpImage(original);
  if (!original || failed) {
    if (fallback !== undefined) return <>{fallback}</>;
    return <span aria-hidden="true" className={cn('block shrink-0 rounded-md bg-muted', className)} />;
  }
  // Lazy and decoded off the main thread: the clip lists show many of these at once and most start off screen.
  // eslint-disable-next-line @next/next/no-img-element
  return <img ref={ref} src={src ?? undefined} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={onError} onLoad={onLoad}
    className={cn('block shrink-0 rounded-md bg-muted object-cover', className)} />;
}
