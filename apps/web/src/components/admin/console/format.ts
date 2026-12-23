/**
 * Number, money, time and place formatting for the admin console. Mono figures, plain words.
 */

/**
 * What an empty value reads as. A dash looks like a glitch or a minus to people who are not engineers, so
 * empty cells and figures say so in words. Use NOT_APPLICABLE where "None" would read wrong, such as a rate
 * with nothing to divide by. Show either in muted text (EmptyValue in kit.tsx).
 */
export const EMPTY_VALUE = 'None';
export const NOT_APPLICABLE = 'n/a';

const numberFormat = new Intl.NumberFormat('en-US');
const compactFormat = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

export function formatNumber(value: number | null | undefined) {
  return value === null || value === undefined || !Number.isFinite(value) ? EMPTY_VALUE : numberFormat.format(value);
}

export function formatCompact(value: number) {
  return Math.abs(value) < 10_000 ? numberFormat.format(value) : compactFormat.format(value);
}

/** Minor units to money: 7900 USD is "$79". Cents show only when there are any. */
export function formatMoney(cents: number, currency = 'USD') {
  const whole = cents % 100 === 0;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency', currency, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2,
    }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(whole ? 0 : 2)} ${currency}`;
  }
}

export function formatUsd(dollars: number) {
  return formatMoney(Math.round(dollars * 100), 'USD');
}

/** Money per currency, joined: "$158 · €25". An empty list is $0. */
export function formatMoneyList(list: Array<{ currency: string; cents: number }>) {
  return list.length ? list.map((row) => formatMoney(row.cents, row.currency)).join(' · ') : formatMoney(0);
}

/** Change against the previous period as a whole percentage; null when there was nothing before. */
export function percentChange(current: number, previous: number) {
  if (!previous) return current ? null : 0;
  return Math.round(((current - previous) / previous) * 100);
}

export function formatDate(value: string | number | Date | null | undefined) {
  if (!value) return EMPTY_VALUE;
  return new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatDateTime(value: string | Date | null | undefined) {
  if (!value) return EMPTY_VALUE;
  return new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** "4 min ago", "3 h ago", "2 days ago", then a date. */
export function timeAgo(value: string | number | Date | null | undefined, now = Date.now()) {
  if (!value) return 'never';
  const seconds = Math.max(0, Math.round((now - new Date(value).getTime()) / 1000));
  if (seconds < 45) return 'just now';
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`;
  if (seconds < 86_400 * 1.5) return '1 day ago';
  if (seconds < 86_400 * 14) return `${Math.round(seconds / 86_400)} days ago`;
  return formatDate(value);
}

/** Seconds as "45 s", "12 min", "3 h 20 min". */
export function formatDuration(seconds: number | null | undefined) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return EMPTY_VALUE;
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return m ? `${h} h ${m} min` : `${h} h`;
}

let regionNames: Intl.DisplayNames | null | undefined;

/** "DE" to "Germany"; unknown codes stay as written. */
export function countryName(code: string | null | undefined) {
  if (!code) return 'Unknown location';
  if (regionNames === undefined) {
    try { regionNames = new Intl.DisplayNames(['en'], { type: 'region' }); } catch { regionNames = null; }
  }
  try { return regionNames?.of(code) ?? code; } catch { return code; }
}

/** Short axis label for a YYYY-MM-DD day. */
export function dayLabel(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}
