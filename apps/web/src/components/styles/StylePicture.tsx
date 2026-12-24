'use client';

import React, { useEffect, useRef, useState } from 'react';
import { usePrefersReducedMotion } from '@/components/home/HeroClip';
import type { EditingStyle } from '@/lib/editing-style';
import { STYLE_GROUPS } from '@/lib/run-style';
import { cn } from '@/lib/utils';
import { StylePreview } from './StylePreview';

/** Where the captions sit in the frame, for moving in on them. */
const CAPTION_ORIGIN = { TOP: '50% 15%', MIDDLE: '50% 60%', BOTTOM: '50% 80%' } as const;

const WITH_VIDEO: ReadonlySet<string> = new Set(STYLE_GROUPS.flatMap((group) => group.ids));

/**
 * The example video of a built-in style: stock footage edited by our own renderer (scripts/style-previews.mjs), or null
 * for a style of the workspace's own.
 */
export function styleExample(styleId: string): { video: string; poster: string } | null {
  const slug = styleId.replace(/^builtin:/, '');
  return styleId.startsWith('builtin:') && WITH_VIDEO.has(slug) ? { video: `/media/looks/${slug}.mp4`, poster: `/media/looks/${slug}.jpg` } : null;
}

/**
 * What a style looks like, as a 9:16 picture that fills its box. Built-in styles play their example video: always while
 * on screen with `autoPlay`, else while `active` (pointed at or focused by the parent) or, on touch screens, while on
 * screen. People who asked for less motion keep the still. The workspace's own styles show a drawn caption sample.
 * `closeUp` moves in on the captions, so their words can be read on a small tile; styles whose graphics fill the frame stay whole.
 */
export function StylePicture({ style, active = false, autoPlay = false, closeUp = false, className }: {
  style: Pick<EditingStyle, 'id' | 'spec'>; active?: boolean; autoPlay?: boolean; closeUp?: boolean; className?: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const reduced = usePrefersReducedMotion();
  const [visible, setVisible] = useState(false);
  const [touch, setTouch] = useState(false);
  const example = styleExample(style.id);
  const src = example?.video;
  const art = style.spec.templates;
  const wholeFrame = Boolean(art && (art.studio || art.sequence || art.hookTitle || art.lowerThird || art.statCards || art.wordCards || art.canvas));
  const near = closeUp && !wholeFrame ? { transform: 'scale(1.3)', transformOrigin: CAPTION_ORIGIN[style.spec.captions.position] } : undefined;
  useEffect(() => { setTouch(window.matchMedia('(hover: none)').matches); }, []);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(Boolean(entry?.isIntersecting)), { threshold: 0.6 });
    observer.observe(element);
    return () => observer.disconnect();
  }, [src]);
  const play = !reduced && (active || (visible && (autoPlay || touch)));
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (play) void element.play().catch(() => undefined);
    else element.pause();
  }, [play, src]);

  return (
    <span aria-hidden className={cn('relative block aspect-[9/16] overflow-hidden bg-black', className)}>
      {example
        ? <video ref={video} src={example.video} poster={example.poster} muted loop playsInline preload="none" style={near} className="absolute inset-0 h-full w-full object-cover" />
        : <span className="absolute inset-0 flex items-center justify-center"><StylePreview spec={style.spec} className="border-0" /></span>}
    </span>
  );
}
