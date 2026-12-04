import React from 'react';
import Link from 'next/link';
import { Clapperboard } from 'lucide-react';
import { HeroClipWall } from '@/components/home/HeroClip';
import { BrandLogo, type Brand } from '@/components/home/BrandLogo';
import { hrefFor } from '@/lib/hosts';

const POSTS_TO: { brand: Brand; name: string; color: string }[] = [
  { brand: 'tiktok', name: 'TikTok', color: 'text-foreground' },
  { brand: 'youtube', name: 'YouTube', color: 'text-[#FF0000]' },
  { brand: 'instagram', name: 'Instagram', color: '' },
  { brand: 'facebook', name: 'Facebook', color: 'text-[#0866FF]' },
  { brand: 'x', name: 'X', color: 'text-foreground' },
];

/**
 * The log-in and sign-up frame: the landing page's clip wall, softened, behind one centred card. The form is
 * the only thing to read; under it, the platforms clips are posted to, in their own marks.
 */
export function AuthFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-screen flex-col overflow-hidden bg-background text-foreground">
      <HeroClipWall variant="backdrop" />

      <header className="relative z-10 flex items-center justify-between px-5 py-5 sm:px-10">
        <Link href={hrefFor('/')} className="flex items-center gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <Clapperboard className="h-4 w-4" />
          </span>
          <span className="font-display text-base font-semibold">Clip Network</span>
        </Link>
      </header>

      <main className="relative z-10 flex flex-1 flex-col items-center justify-center px-4 pb-10">
        <div className="w-full max-w-[420px] rounded-2xl border border-border bg-card/90 p-6 shadow-2xl shadow-black/30 backdrop-blur-xl sm:p-8">
          {children}
        </div>

        <div className="mt-8 flex flex-col items-center gap-3">
          <p className="font-mono text-[11px] text-muted-foreground">Clips post to</p>
          <ul className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
            {POSTS_TO.map((p) => (
              <li key={p.brand} className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground/85">
                <BrandLogo brand={p.brand} className={`h-3.5 w-3.5 ${p.color}`} />
                {p.name}
              </li>
            ))}
          </ul>
        </div>
      </main>

      <footer className="relative z-10 flex flex-wrap items-center justify-center gap-x-5 gap-y-1 px-4 pb-6 text-[11px] text-muted-foreground">
        <span>© {new Date().getFullYear()} Clip Network</span>
        <Link href={hrefFor('/terms')} className="hover:text-foreground">Terms</Link>
        <Link href={hrefFor('/privacy')} className="hover:text-foreground">Privacy</Link>
        <Link href={hrefFor('/pricing')} className="hover:text-foreground">Pricing</Link>
      </footer>
    </div>
  );
}
