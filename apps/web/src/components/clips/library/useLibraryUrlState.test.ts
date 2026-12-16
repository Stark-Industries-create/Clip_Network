import { describe, expect, it } from 'vitest';
import { activeFilterCount, readLibraryParams, writeLibraryParams } from './useLibraryUrlState';

describe('library address', () => {
  it('reads the defaults from a plain /clips link and from unknown values', () => {
    expect(readLibraryParams(new URLSearchParams(''))).toEqual({ status: 'all', q: '', sort: 'score', view: 'grid', group: 'score', recording: null });
    const odd = readLibraryParams(new URLSearchParams('status=bogus&view=cards&sort=oldest&group=week'));
    expect(odd).toMatchObject({ status: 'all', view: 'grid', sort: 'score', group: 'score' });
  });

  it('reads the links other pages send', () => {
    expect(readLibraryParams(new URLSearchParams('status=ready')).status).toBe('ready');
    expect(readLibraryParams(new URLSearchParams('status=fix')).status).toBe('fix');
    expect(readLibraryParams(new URLSearchParams('view=history')).view).toBe('history');
    expect(readLibraryParams(new URLSearchParams('recording=r1&group=source')).recording).toBe('r1');
  });

  it('never writes a default and keeps other parameters', () => {
    expect(writeLibraryParams('', { status: 'all', sort: 'score', view: 'grid', group: 'score', q: '' })).toBe('');
    expect(writeLibraryParams('layout=classic&status=ready', { status: 'all' })).toBe('layout=classic');
    expect(writeLibraryParams('', { status: 'ready', q: '  goal  ', sort: 'recent' })).toBe('status=ready&q=goal&sort=recent');
    expect(writeLibraryParams('q=old&view=list', { q: '' })).toBe('view=list');
  });

  it('counts the filters that differ from the defaults', () => {
    expect(activeFilterCount({ status: 'all', q: ' ', sort: 'score', group: 'score' })).toBe(0);
    expect(activeFilterCount({ status: 'ready', q: 'x', sort: 'recent', group: 'none' })).toBe(4);
  });
});
