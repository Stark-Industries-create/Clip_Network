'use client';

import React from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/providers/AuthProvider';
import { SupportAndDocsView } from '@/components/SaasAccountViews';

export default function SupportPage() {
  const { token, notify } = useAuth();
  return (
    <AppShell
      title="Support & Help"
      subtitle="Send us a question or report a problem. We reply by email."
      breadcrumb="WORKSPACE / SUPPORT"
    >
      {token && <SupportAndDocsView token={token} onNotify={(m) => notify(m, 'success')} onError={(m) => notify(m, 'error')} />}
    </AppShell>
  );
}
