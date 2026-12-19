'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * Modal dialog on the native <dialog>: focus is trapped, Escape closes it and the page behind is inert.
 * Clicking the backdrop closes it too.
 */
export function Dialog({
  open, onClose, title, description, children, footer, className,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  // Selecting text and letting go outside the dialog also ends in a click on it; only a press that began there closes.
  const pressedBackdrop = React.useRef(false);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onPointerDown={(e) => { pressedBackdrop.current = e.target === ref.current; }}
      onClick={(e) => { if (e.target === ref.current && pressedBackdrop.current) onClose(); }}
      className={cn(
        // m-auto centres it: the global reset sets every margin to 0, which would pin it to the top left.
        'm-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-xl border border-border bg-card p-0 text-card-foreground shadow-xl backdrop:bg-black/60 backdrop:backdrop-blur-sm',
        className,
      )}
    >
      <div className="p-5">
        <h2 id={titleId} className="font-display text-lg font-semibold">{title}</h2>
        {description && <div className="mt-1.5 text-sm text-muted-foreground">{description}</div>}
        {children && <div className="mt-4">{children}</div>}
      </div>
      {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3">{footer}</div>}
    </dialog>
  );
}

/**
 * A confirm reads like "Discard unsaved changes?": a short question, at most one sentence naming the exact thing,
 * a quiet Cancel and one button that says the verb ("Discard", "Disconnect"). There is no generic default label.
 */
type ConfirmOptions = { title: string; description?: React.ReactNode; confirmLabel: string; cancelLabel?: string; destructive?: boolean };

/**
 * A promise-based replacement for window.confirm: `if (await confirm({ title: 'Disconnect?' })) …`.
 * Render the returned `dialog` element once in the component.
 */
export function useConfirm() {
  const [pending, setPending] = React.useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);
  const confirm = React.useCallback((options: ConfirmOptions) => new Promise<boolean>((resolve) => {
    setPending({ ...options, resolve });
  }), []);
  const settle = (ok: boolean) => {
    pending?.resolve(ok);
    setPending(null);
  };
  const dialog = (
    <Dialog
      open={Boolean(pending)}
      onClose={() => settle(false)}
      title={pending?.title ?? ''}
      description={pending?.description}
      footer={(
        <>
          {/* A destructive confirm starts on Cancel, so a reflex Enter does not delete. */}
          <Button variant="ghost" size="sm" onClick={() => settle(false)} autoFocus={Boolean(pending?.destructive)}>{pending?.cancelLabel ?? 'Cancel'}</Button>
          <Button variant={pending?.destructive ? 'destructive' : 'default'} size="sm" onClick={() => settle(true)} autoFocus={!pending?.destructive}>
            {pending?.confirmLabel}
          </Button>
        </>
      )}
    />
  );
  return { confirm, dialog };
}
