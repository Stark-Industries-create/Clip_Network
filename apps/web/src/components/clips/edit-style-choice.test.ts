import { describe, expect, it } from 'vitest';
import { styleVersionRequest } from './edit-style-choice';

describe('styleVersionRequest', () => {
  it('sends the style as an edit, the only place the API accepts it', () => {
    expect(styleVersionRequest(3, 'builtin:viral-pace')).toEqual({ baseVersion: 3, edits: { editingStyleId: 'builtin:viral-pace' } });
  });
});
