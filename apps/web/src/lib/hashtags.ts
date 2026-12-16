/** Hashtags typed with spaces or commas between them, each with one # and listed once. */
export function parseHashtags(text: string): string[] {
  const seen = new Set<string>();
  return text.split(/[\s,]+/).map((word) => word.replace(/^#+/, '')).filter((word) => {
    const key = word.toLowerCase();
    return word && !seen.has(key) && seen.add(key);
  }).map((word) => `#${word}`);
}
