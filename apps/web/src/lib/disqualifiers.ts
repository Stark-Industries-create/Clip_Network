const LABELS: Record<string, string> = {
  LOGO_DETECTED: 'Logo visible',
  LOW_VALUE_CLICKBAIT: 'Looks like clickbait',
  MISSING_REQUIRED_TOPIC: 'Missing required topic',
};

/** Turn a brand-check code such as BANNED_KEYWORD:foo into reader text ("Banned word: foo"). */
export function describeDisqualifier(code: string): string {
  if (LABELS[code]) return LABELS[code];
  if (code.startsWith('BANNED_KEYWORD:')) return `Banned word: ${code.slice('BANNED_KEYWORD:'.length)}`;
  if (!/^[A-Z0-9_]+$/.test(code)) return code;
  const text = code.toLowerCase().replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
