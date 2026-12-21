import {
  Activity, BarChart3, Building2, CreditCard, Film, Gauge, Globe2, Inbox, LifeBuoy, ListChecks, Mail, Megaphone, PlugZap, ScrollText, ShieldCheck, Users,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export type AdminNavItem = { href: string; label: string; icon: LucideIcon };

/** The admin console's pages, grouped as they appear in the navigation rail. */
export const ADMIN_NAV: Array<{ group: string; items: AdminNavItem[] }> = [
  {
    group: 'Monitor',
    items: [
      { href: '/admin', label: 'Overview', icon: Gauge },
      { href: '/admin/live', label: 'Live map', icon: Globe2 },
      { href: '/admin/analytics', label: 'Analytics', icon: BarChart3 },
    ],
  },
  {
    group: 'Customers',
    items: [
      { href: '/admin/users', label: 'People', icon: Users },
      { href: '/admin/workspaces', label: 'Workspaces', icon: Building2 },
      { href: '/admin/subscriptions', label: 'Billing', icon: CreditCard },
      { href: '/admin/waitlist', label: 'Waitlist', icon: Inbox },
      { href: '/admin/support', label: 'Support', icon: LifeBuoy },
      { href: '/admin/samples', label: 'Samples', icon: Film },
    ],
  },
  {
    group: 'Marketing',
    items: [
      { href: '/admin/email', label: 'Email', icon: Mail },
      { href: '/admin/marketing', label: 'In-app messages', icon: Megaphone },
    ],
  },
  {
    group: 'Platform',
    items: [
      { href: '/admin/operations', label: 'Clip processing', icon: ListChecks },
      { href: '/admin/health', label: 'System health', icon: Activity },
      { href: '/admin/audit', label: 'Audit log', icon: ScrollText },
      { href: '/admin/security', label: 'Sign-ins & keys', icon: ShieldCheck },
      { href: '/admin/integrations', label: 'Connected services', icon: PlugZap },
    ],
  },
];

export function isAdminActive(pathname: string, href: string) {
  return href === '/admin' ? pathname === '/admin' : pathname === href || pathname.startsWith(`${href}/`);
}

/** Each page's timecode, as the landing page numbers its sections: group then page, e.g. `02:01` for People. */
export function adminCode(groupIndex: number, itemIndex: number) {
  return `${String(groupIndex + 1).padStart(2, '0')}:${String(itemIndex + 1).padStart(2, '0')}`;
}

/** Where a path sits in the console: its timecode and group, or null outside the listed pages. */
export function adminPlace(pathname: string): { code: string; group: string } | null {
  for (const [g, section] of ADMIN_NAV.entries()) {
    for (const [i, item] of section.items.entries()) {
      if (isAdminActive(pathname, item.href)) return { code: adminCode(g, i), group: section.group };
    }
  }
  return null;
}
