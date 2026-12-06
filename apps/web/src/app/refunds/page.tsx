import React from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { LEGAL_EMAIL, LegalPage } from '@/components/layout/LegalPage';

export const metadata: Metadata = { title: 'Refund Policy' };

/** Days after a charge in which a paid plan can be refunded in full. Keep in step with the terms. */
const REFUND_WINDOW_DAYS = 14;

export default function RefundsPage() {
  return (
    <LegalPage title="Refund Policy">
      <p>
        Clip Network subscriptions are sold through Paddle.com, our merchant of record. Paddle processes the payment,
        issues the invoice and handles refunds and sales tax on our behalf.
      </p>

      <h2>{REFUND_WINDOW_DAYS}-day refunds</h2>
      <ul>
        <li>
          If you are not happy with a paid plan, ask for a refund within {REFUND_WINDOW_DAYS} days of the charge and you
          get the full amount of that charge back. This covers your first payment and every renewal.
        </li>
        <li>You do not need to give a reason.</li>
        <li>
          After a refund the subscription is cancelled and the workspace moves to the Free plan. Your clips and recordings
          stay in the workspace within the Free plan&apos;s limits.
        </li>
      </ul>

      <h2>After {REFUND_WINDOW_DAYS} days</h2>
      <p>
        Charges older than {REFUND_WINDOW_DAYS} days are not refunded, except where the law requires it. You can cancel
        at any time in Settings &gt; Plan &amp; billing; the plan stays active until the end of the period you paid for and
        does not renew.
      </p>

      <h2>Plan changes</h2>
      <p>
        A plan change is settled pro rata straight away: a bigger plan charges the difference for the rest of the current
        period, and a smaller one leaves a credit that Paddle takes off your next payments.
      </p>

      <h2>How to ask for a refund</h2>
      <ul>
        <li>
          Reply to the Paddle receipt email, or use the link in it to manage your order at{' '}
          <a href="https://paddle.net" rel="noopener noreferrer">paddle.net</a>.
        </li>
        <li>
          Or email <a href={`mailto:${LEGAL_EMAIL}`}>{LEGAL_EMAIL}</a> from the account&apos;s email address with the
          workspace name.
        </li>
      </ul>
      <p>Refunds go back to the original payment method, usually within 5 to 10 business days.</p>

      <p>
        See also our <Link href="/terms">Terms of Service</Link> and <Link href="/privacy">Privacy Policy</Link>.
      </p>
    </LegalPage>
  );
}
