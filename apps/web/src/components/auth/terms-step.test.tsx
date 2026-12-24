import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TermsCheckbox } from './TermsCheckbox';
import { needsTerms } from './TermsStep';

describe('terms step', () => {
  it('stops a signed-in person who has not accepted the current terms', () => {
    expect(needsTerms({ termsAccepted: false, onboardingCompleted: true }, '/dashboard')).toBe(true);
    expect(needsTerms({ termsAccepted: false, onboardingCompleted: false }, '/onboarding')).toBe(true);
    // A new account that came for a paid plan accepts before its checkout.
    expect(needsTerms({ termsAccepted: false, onboardingCompleted: false }, '/settings/billing')).toBe(true);
  });

  it('leaves everyone else alone, and keeps Settings open to existing accounts', () => {
    expect(needsTerms({ termsAccepted: true, onboardingCompleted: true }, '/dashboard')).toBe(false);
    expect(needsTerms({ onboardingCompleted: true }, '/dashboard')).toBe(false);
    expect(needsTerms({ termsAccepted: false, onboardingCompleted: true }, '/settings/profile')).toBe(false);
  });

  it('starts unticked, is required and links to both documents', () => {
    const html = renderToStaticMarkup(<TermsCheckbox checked={false} onChange={() => undefined} />);
    expect(html).toContain('required');
    expect(html).not.toContain('checked');
    expect(html).toContain('/terms');
    expect(html).toContain('/privacy');
  });
});
