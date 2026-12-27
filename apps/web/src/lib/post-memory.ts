import { onePerPlatform, type RepeatPost } from './repeat-posts';

/**
 * What the post dialogs remember on this device, so posting again is one press:
 * - the accounts last posted to for each creator, picked again next time for that creator's clips;
 * - whether "Send this creator's future clips here too" was left on (on until someone turns it off).
 * Kept in localStorage; when storage is unavailable nothing is remembered and the defaults apply.
 */

const accountsKey = (creatorId: string) => `clipnetwork.postTo.${creatorId}`;
const FUTURE_KEY = 'clipnetwork.routeFuture';

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function store(): Store | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

/** The account ids last posted to for this creator; null when none are remembered. */
export function rememberedAccounts(creatorId: string | null | undefined, from: Store | null = store()): string[] | null {
  if (!creatorId || !from) return null;
  try {
    const value = JSON.parse(from.getItem(accountsKey(creatorId)) ?? 'null') as unknown;
    return Array.isArray(value) && value.every((id) => typeof id === 'string') && value.length ? value : null;
  } catch {
    return null;
  }
}

export function rememberAccounts(creatorId: string | null | undefined, ids: readonly string[], to: Store | null = store()) {
  if (!creatorId || !to || !ids.length) return;
  try { to.setItem(accountsKey(creatorId), JSON.stringify([...new Set(ids)])); } catch { /* storage full or blocked */ }
}

/**
 * The accounts to start with: the remembered ones that can take the clip; when none of those can, one account per
 * platform. Never every account: the same clip on several channels of one platform is a repeat.
 */
export function startingAccounts(available: readonly { id: string; platform: string }[], remembered: readonly string[] | null,
  repeats: readonly RepeatPost[] = []): string[] {
  const kept = remembered ? available.filter((account) => remembered.includes(account.id)) : [];
  return (kept.length ? kept : onePerPlatform(available, repeats)).map((account) => account.id);
}

/** Whether "future clips here too" starts on: on unless it was last turned off. */
export function futureDefault(from: Store | null = store()): boolean {
  try { return from?.getItem(FUTURE_KEY) !== 'off'; } catch { return true; }
}

export function rememberFuture(on: boolean, to: Store | null = store()) {
  try { to?.setItem(FUTURE_KEY, on ? 'on' : 'off'); } catch { /* storage full or blocked */ }
}
