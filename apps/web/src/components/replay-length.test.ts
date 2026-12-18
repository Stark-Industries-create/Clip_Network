import { describe, expect, it } from 'vitest';
import { length } from './replay-length';

describe('length', () => {
  it('shows seconds under a minute instead of 0 min', () => {
    expect(length(19)).toBe('19 s');
    expect(length(0.2)).toBe('1 s');
  });
  it('shows minutes and hours above that', () => {
    expect(length(45 * 60)).toBe('45 min');
    expect(length(2 * 3600 + 5 * 60)).toBe('2 h 5 min');
    expect(length(3600)).toBe('1 h');
  });
});
