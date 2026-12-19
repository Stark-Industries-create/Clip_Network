'use client';

import React from 'react';
import { Gamepad2, UserRound, Volume2 } from 'lucide-react';
import type { StylePills } from '@/lib/run-style';
import { cn } from '@/lib/utils';

/**
 * A drawn 9:16 phone frame showing what a clip style looks like: facecam on top with the game below, or one full
 * frame; big word-pop captions with one word lit, or a clean caption line; and a sound badge when effects are on.
 * It is a picture of the choice, not a render, so it needs no video and loads instantly.
 */
export function LookPicture({ pills, size = 'sm', caption = 'THAT WAS INSANE', className }: {
  pills: StylePills; size?: 'sm' | 'lg'; caption?: string; className?: string;
}) {
  const big = size === 'lg';
  const words = caption.split(' ');
  const lit = Math.min(1, words.length - 1);
  return (
    <span aria-hidden className={cn('relative block aspect-[9/16] overflow-hidden rounded-md border border-border bg-black', className)}>
      {pills.facecamSplit ? (
        <span className="absolute inset-0 flex flex-col">
          <span className="flex h-[38%] items-center justify-center border-b border-white/15 bg-[hsl(220_12%_22%)]">
            <UserRound className={cn('text-white/70', big ? 'h-14 w-14' : 'h-6 w-6')} strokeWidth={1.5} />
          </span>
          <span className="flex flex-1 items-center justify-center bg-[hsl(200_30%_14%)]">
            <Gamepad2 className={cn('text-white/45', big ? 'h-16 w-16' : 'h-7 w-7')} strokeWidth={1.25} />
          </span>
        </span>
      ) : (
        <span className="absolute inset-0 flex items-center justify-center bg-[hsl(220_12%_20%)]">
          <UserRound className={cn('text-white/70', big ? 'h-24 w-24' : 'h-10 w-10')} strokeWidth={1.25} />
        </span>
      )}

      <span className={cn('absolute inset-x-0 flex justify-center px-2 text-center', pills.facecamSplit ? 'top-[42%]' : 'bottom-[22%]')}>
        {pills.wordPop ? (
          <span className={cn('flex flex-wrap justify-center gap-x-1 font-display font-black uppercase leading-none text-white [text-shadow:0_2px_0_rgb(0_0_0/0.85)]',
            big ? 'text-2xl' : 'text-[10px]')}>
            {words.map((word, i) => (
              <span key={`${word}-${i}`} className={cn(i === lit && 'rounded-sm bg-primary px-0.5 text-primary-foreground [text-shadow:none]')}>{word}</span>
            ))}
          </span>
        ) : (
          <span className={cn('rounded-sm bg-black/70 font-medium text-white', big ? 'px-2 py-1 text-base' : 'px-1 py-px text-[8px]')}>
            {caption.charAt(0) + caption.slice(1).toLowerCase()}
          </span>
        )}
      </span>

      {pills.autoSfx && (
        <span className={cn('absolute right-1.5 top-1.5 flex items-center justify-center rounded-full bg-black/65 text-white', big ? 'h-8 w-8' : 'h-4 w-4')}>
          <Volume2 className={big ? 'h-4 w-4' : 'h-2.5 w-2.5'} />
        </span>
      )}
    </span>
  );
}

/**
 * A picked-or-not choice card with the drawn phone on the left and its name and one line on the right, the way a
 * recipe or style is chosen. The whole card is the button.
 */
export function LookCard({ pills, label, hint, selected, onSelect }: {
  pills: StylePills; label: string; hint: string; selected: boolean; onSelect: () => void;
}) {
  return (
    <button type="button" aria-pressed={selected} onClick={onSelect}
      className={cn('group flex min-h-[5.5rem] w-full items-center gap-3 rounded-xl border p-2 pr-3 text-left transition-colors duration-150 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
        selected ? 'border-primary bg-primary/[0.08] ring-1 ring-primary/50' : 'border-border bg-card hover:border-foreground/30')}>
      <LookPicture pills={pills} className="w-12 shrink-0" />
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{hint}</span>
      </span>
    </button>
  );
}
