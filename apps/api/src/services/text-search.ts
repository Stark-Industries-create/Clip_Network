/**
 * Text search that ignores case: Postgres needs `mode: 'insensitive'`; SQLite (tests) has no such option and
 * already compares ASCII without case. Tries the first and falls back to the second.
 */
export async function withSearch<T>(run: (insensitive: boolean) => Promise<T>): Promise<T> {
  try {
    return await run(true);
  } catch (error) {
    if (error instanceof Error && /mode|insensitive|Unknown argument/i.test(error.message)) return run(false);
    throw error;
  }
}

export function contains(q: string, insensitive: boolean) {
  return insensitive ? { contains: q, mode: 'insensitive' as const } : { contains: q };
}
