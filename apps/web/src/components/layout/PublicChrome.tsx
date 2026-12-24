'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ArrowRight, Menu, Moon, Sun, X } from 'lucide-react';
import { BrandMark } from '@/components/brand/BrandMark';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/providers/AuthProvider';
import { BrandLogo, type Brand } from '@/components/home/BrandLogo';
import { hrefFor, isSitePath } from '@/lib/hosts';
import { countSiteStep } from '@/lib/site-steps';
import { useWaitlistMode } from '@/components/auth/WaitlistForm';

const NAV_LINKS = [
  { href: hrefFor('/product'), label: 'How it works' },
  { href: hrefFor('/features'), label: 'Features' },
  { href: hrefFor('/pricing'), label: 'Pricing' },
  { href: hrefFor('/docs'), label: 'Docs' },
];

export function PublicNavbar() {
  const pathname = usePathname();
  const { booting, user, theme, toggleTheme } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  // A visit is a public page opened by someone who is not signed in.
  useEffect(() => { if (!booting && !user && isSitePath(pathname)) countSiteStep('SITE_VISITED'); }, [booting, user, pathname]);
  // While the waitlist is on it is the only way in, so the header says the same thing as the page's own button.
  const beta = useWaitlistMode() === true;
  const startLabel = beta ? 'Join the beta' : 'Start free';

  return (
    <header className="sticky top-0 z-40 border-b border-border/80 bg-background/90 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between px-4 sm:px-6">
        <Link href={hrefFor('/')} className="flex items-center gap-2.5">
          <BrandMark size={32} motion="hover" />
          <span className="font-display text-[15px] font-semibold tracking-tight">
            Clip Network
          </span>
        </Link>

        <nav className="hidden md:flex items-center gap-7 text-sm">
          {NAV_LINKS.map((item) => {
            const active = hrefFor(pathname) === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={`transition-colors ${
                  active ? 'text-foreground font-medium' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="hidden md:flex items-center gap-2.5">
          <Button
            variant="ghost"
            size="icon"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
          {user ? (
            <Button size="sm" asChild>
              <Link href={hrefFor('/dashboard')}>
                Open workspace <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
              </Link>
            </Button>
          ) : (
            <>
              <Button variant="ghost" size="sm" asChild>
                <Link href={hrefFor('/login')}>Log in</Link>
              </Button>
              {/* Outline, not lime: every public page has its own lime button, and two lime buttons compete. */}
              <Button variant="outline" size="sm" asChild>
                <Link href={hrefFor('/register')}>
                  {startLabel} <ArrowRight className="ml-1.5 h-3.5 w-3.5" aria-hidden />
                </Link>
              </Button>
            </>
          )}
        </div>

        <div className="flex md:hidden items-center gap-1.5">
          {/* Sign-up stays one tap away on phones; the theme switch is in the menu. */}
          <Button variant="outline" className="h-11 px-4" asChild>
            <Link href={hrefFor(user ? '/dashboard' : '/register')}>{user ? 'Workspace' : startLabel}</Link>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-11 w-11"
            onClick={() => setMobileOpen((o) => !o)}
            aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={mobileOpen}
            aria-controls="public-mobile-menu"
          >
            {mobileOpen ? <X className="h-5 w-5" aria-hidden /> : <Menu className="h-5 w-5" aria-hidden />}
          </Button>
        </div>
      </div>

      {mobileOpen && (
        <div id="public-mobile-menu" className="border-t border-border bg-background px-4 py-4 md:hidden space-y-3">
          <div className="flex flex-col space-y-2 text-sm">
            {NAV_LINKS.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className="flex min-h-11 items-center text-muted-foreground hover:text-foreground"
              >
                {item.label}
              </Link>
            ))}
            <button type="button" onClick={toggleTheme} className="flex min-h-11 items-center gap-2 text-left text-muted-foreground hover:text-foreground">
              {theme === 'dark' ? <Sun className="h-4 w-4" aria-hidden /> : <Moon className="h-4 w-4" aria-hidden />}
              {theme === 'dark' ? 'Light theme' : 'Dark theme'}
            </button>
          </div>
          <div className="flex gap-2 pt-2 border-t border-border">
            {user ? (
              <Button className="h-11 w-full" asChild>
                <Link href={hrefFor('/dashboard')}>Open workspace</Link>
              </Button>
            ) : (
              <>
                <Button variant="outline" className="h-11 flex-1" asChild>
                  <Link href={hrefFor('/login')}>Log in</Link>
                </Button>
                <Button className="h-11 flex-1" asChild>
                  <Link href={hrefFor('/register')}>{startLabel}</Link>
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
}

const FOOTER_PLATFORMS: [Brand, string, string][] = [
  ['tiktok', 'TikTok', 'text-foreground'],
  ['youtube', 'YouTube Shorts', 'text-[#FF0000]'],
  ['instagram', 'Instagram Reels', ''],
  ['facebook', 'Facebook Reels', 'text-[#0866FF]'],
  ['x', 'X', 'text-foreground'],
];

/** Links to the search landing pages (lib/seo-content.ts), so every one is reachable from every public page. */
const FOOTER_USE_CASES: [string, string][] = [
  ['/ai-clipping-tool', 'AI clipping tool'],
  ['/free-clipping-tool', 'Free clipping tool'],
  ['/auto-clipper', 'Auto clipper'],
  ['/live-clipping', 'AI live clipping'],
  ['/twitch-clip-maker', 'Twitch clipper'],
  ['/kick-vod-clipper', 'Kick VOD clipper'],
  ['/kick-clips-to-tiktok', 'Kick clips to TikTok'],
  ['/youtube-clip-maker', 'YouTube clipper'],
  ['/youtube-live-clips', 'YouTube Shorts maker'],
  ['/auto-post-clips', 'Auto-post clips'],
  ['/clipping-agency-software', 'For clipping agencies'],
  ['/clipping-campaigns', 'Clipping campaigns'],
];

/** Comparison pages for people searching for other clipping tools by name. */
const FOOTER_COMPARE: [string, string][] = [
  ['/opus-clip-alternative', 'OpusClip alternatives'],
  ['/vs-opusclip', 'Clip Network vs OpusClip'],
  ['/vizard-alternative', 'Vizard alternative'],
  ['/klap-alternative', 'Klap alternative'],
  ['/submagic-alternative', 'Submagic alternative'],
  ['/eklipse-alternative', 'Eklipse alternative'],
  ['/reap-alternative', 'Reap alternative'],
];

export function PublicFooter() {
  return (
    <footer className="border-t border-border bg-background">
      <div className="mx-auto max-w-[1280px] px-4 py-14 sm:px-6">
        <div className="grid gap-10 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-8">
          <div className="md:col-span-3 lg:col-span-2 space-y-3">
            <Link href={hrefFor('/')} className="flex items-center gap-2.5">
              <BrandMark size={28} motion="hover" />
              <span className="font-display text-sm font-semibold">Clip Network</span>
            </Link>
            <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
              Turns streams into captioned short clips and posts the ones you approve.
            </p>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="font-medium text-foreground">Product</div>
            <ul className="space-y-2 text-muted-foreground">
              <li><Link href={hrefFor('/product')} className="hover:text-foreground">How it works</Link></li>
              <li><Link href={hrefFor('/features')} className="hover:text-foreground">Features</Link></li>
              <li><Link href={hrefFor('/pricing')} className="hover:text-foreground">Pricing</Link></li>
            </ul>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="font-medium text-foreground">Use cases</div>
            <ul className="space-y-2 text-muted-foreground">
              {FOOTER_USE_CASES.map(([path, name]) => (
                <li key={path}><Link href={hrefFor(path)} className="hover:text-foreground">{name}</Link></li>
              ))}
            </ul>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="font-medium text-foreground">Developers &amp; Help</div>
            <ul className="space-y-2 text-muted-foreground">
              <li><Link href={hrefFor('/docs')} className="hover:text-foreground">Documentation</Link></li>
              <li><Link href={hrefFor('/guides')} className="hover:text-foreground">Guides</Link></li>
              <li><Link href={hrefFor('/clipping-pay-calculator')} className="hover:text-foreground">Clipping pay calculator</Link></li>
              <li><Link href={hrefFor('/moment-finder')} className="hover:text-foreground">Stream moment finder</Link></li>
              <li><Link href={hrefFor('/docs#api-reference')} className="hover:text-foreground">Connect other apps</Link></li>
              <li><Link href={hrefFor('/support')} className="hover:text-foreground">Support</Link></li>
              <li><Link href={hrefFor('/about')} className="hover:text-foreground">About</Link></li>
            </ul>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="font-medium text-foreground">Compare</div>
            <ul className="space-y-2 text-muted-foreground">
              {FOOTER_COMPARE.map(([path, name]) => (
                <li key={path}><Link href={hrefFor(path)} className="hover:text-foreground">{name}</Link></li>
              ))}
            </ul>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="font-medium text-foreground">Posts to</div>
            <ul className="space-y-2 text-muted-foreground">
              {FOOTER_PLATFORMS.map(([brand, name, color]) => (
                <li key={brand} className="inline-flex w-full items-center gap-2">
                  <BrandLogo brand={brand} className={`h-3.5 w-3.5 ${color}`} />{name}
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="font-medium text-foreground">Account</div>
            <ul className="space-y-2 text-muted-foreground">
              <li><Link href={hrefFor('/login')} className="hover:text-foreground">Log in</Link></li>
              <li><Link href={hrefFor('/register')} className="hover:text-foreground">Create workspace</Link></li>
              <li><Link href={hrefFor('/forgot-password')} className="hover:text-foreground">Reset password</Link></li>
            </ul>
          </div>
        </div>

        {/* Decorative wordmark. The words are CSS content, not text, so contrast checks (meant for text people
            have to read) do not flag the deliberately faint type. */}
        <div aria-hidden="true" className="mt-14 select-none font-poster text-[clamp(3rem,13.5vw,12rem)] leading-[0.8] text-foreground/[0.06]">
          <span className="before:content-['Clip']" /> <span className="text-primary/[0.14] before:content-['Network']" />
        </div>

        <div className="mt-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border-t border-border pt-6 text-[11px] text-muted-foreground">
          <span>© {new Date().getFullYear()} Clip Network. All rights reserved.</span>
          <div className="flex items-center gap-4">
            <Link href={hrefFor('/privacy')} className="hover:text-foreground">Privacy</Link>
            <Link href={hrefFor('/terms')} className="hover:text-foreground">Terms</Link>
            <Link href={hrefFor('/refunds')} className="hover:text-foreground">Refunds</Link>
          </div>
        </div>
      </div>
    </footer>
  );
}
