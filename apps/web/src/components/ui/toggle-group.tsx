'use client';

import * as React from 'react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/*
 * shadcn/ui's ToggleGroup API (single choice) built on the kit's Button, without another dependency: one choice of a
 * few (a view, a filter, a mode). The group is one Tab stop; the arrow keys, Home and End move between choices and
 * Space or Enter picks one, as in Radix's ToggleGroup, which also announces a single-choice group as radios. `chips` sets the choices apart (filters with counts);
 * `segmented` joins them into one control (a view switch).
 */
type Variant = 'chips' | 'segmented';
type Ctx = { value: string; onValueChange: (value: string) => void; variant: Variant; size: ButtonProps['size']; quiet: boolean };
const ToggleGroupContext = React.createContext<Ctx | null>(null);

type ToggleGroupProps = Omit<React.ComponentProps<'div'>, 'onChange' | 'defaultValue'> & {
  type?: 'single';
  value: string;
  onValueChange: (value: string) => void;
  variant?: Variant;
  size?: ButtonProps['size'];
  /** Unchosen items without a border (chips are outlined by default). */
  quiet?: boolean;
};

const ITEM = '[data-slot="toggle-group-item"]:not(:disabled)';

export function ToggleGroup({ type: _type = 'single', value, onValueChange, variant = 'chips', size = 'sm', quiet = false, className, onKeyDown, children, ...props }: ToggleGroupProps) {
  const ref = React.useRef<HTMLDivElement>(null);
  const ctx = React.useMemo(() => ({ value, onValueChange, variant, size, quiet }), [value, onValueChange, variant, size, quiet]);

  // One Tab stop: the chosen item, or the first when nothing in the group is chosen. Set on every render from the
  // DOM, so an item made tabbable as the fallback is reset once something is chosen (or loads later).
  React.useLayoutEffect(() => {
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>(ITEM) ?? []);
    for (const item of items) item.tabIndex = item.getAttribute('aria-checked') === 'true' ? 0 : -1;
    if (items.length && !items.some((item) => item.tabIndex === 0)) items[0].tabIndex = 0;
  });

  function move(event: React.KeyboardEvent<HTMLDivElement>) {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>(ITEM) ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const keys: Record<string, number> = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 };
    const next = keys[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[(next + items.length) % items.length]?.focus();
  }

  return (
    <ToggleGroupContext.Provider value={ctx}>
      <div
        ref={ref}
        role="radiogroup"
        data-slot="toggle-group"
        data-variant={variant}
        onKeyDown={move}
        className={cn(variant === 'segmented' ? 'flex w-fit rounded-md border border-border' : 'flex flex-wrap items-center gap-1.5', className)}
        {...props}
      >
        {children}
      </div>
    </ToggleGroupContext.Provider>
  );
}

type ToggleGroupItemProps = Omit<ButtonProps, 'value' | 'variant' | 'onClick'> & { value: string };

export function ToggleGroupItem({ value, className, size, children, ...props }: ToggleGroupItemProps) {
  const group = React.useContext(ToggleGroupContext);
  if (!group) throw new Error('ToggleGroupItem must be inside a ToggleGroup');
  const on = group.value === value;
  return (
    <Button
      type="button"
      data-slot="toggle-group-item"
      data-state={on ? 'on' : 'off'}
      role="radio"
      aria-checked={on}
      tabIndex={on ? 0 : -1}
      size={size ?? group.size}
      variant={on ? 'selected' : group.variant === 'chips' && !group.quiet ? 'outline' : 'ghost'}
      onClick={() => group.onValueChange(value)}
      className={cn(group.variant === 'segmented' && 'rounded-none first:rounded-l-md last:rounded-r-md', className)}
      {...props}
    >
      {children}
    </Button>
  );
}
