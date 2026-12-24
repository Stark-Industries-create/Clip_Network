/**
 * The body that makes a new version of a clip in another editing style (POST /api/v1/clips/:id/versions). The
 * style is an edit like any other, so it goes inside `edits`; the API refuses unknown top-level fields.
 */
export function styleVersionRequest(baseVersion: number, editingStyleId: string) {
  return { baseVersion, edits: { editingStyleId } };
}
