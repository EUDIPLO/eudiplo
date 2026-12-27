import { describe, expect, it } from 'vitest';
import { joinList } from './join-list';

describe('joinList', () => {
  it('joins none, one, two and more items as a sentence names them', () => {
    expect(joinList([])).toBe('');
    expect(joinList(['A'])).toBe('A');
    expect(joinList(['A', 'B'])).toBe('A and B');
    expect(joinList(['A', 'B', 'C'])).toBe('A, B and C');
  });
});
