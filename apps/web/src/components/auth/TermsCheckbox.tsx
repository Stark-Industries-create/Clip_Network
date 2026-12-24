import React from 'react';
import Link from 'next/link';
import { Checkbox } from '@/components/ui/checkbox';
import { hrefFor } from '@/lib/hosts';

/** The required box on sign-up and on TermsStep. The links open in a new tab, so nothing typed is lost. */
export function TermsCheckbox({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label htmlFor="terms" className="flex items-start gap-2 pt-1 text-xs text-muted-foreground">
      <Checkbox id="terms" required checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5" />
      <span>
        I accept the <Link href={hrefFor('/terms')} target="_blank" className="underline">Terms of Service</Link> and{' '}
        <Link href={hrefFor('/privacy')} target="_blank" className="underline">Privacy Policy</Link>.
      </span>
    </label>
  );
}
