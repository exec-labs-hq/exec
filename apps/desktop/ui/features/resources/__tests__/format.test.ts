import { describe, expect, it } from 'vitest';

import { countWorkingAgents, formatBytes, memoryTone } from '../model/format.js';

describe('resources format', () => {
  it('switches unit at a gigabyte', () => {
    expect(formatBytes(820 * 1024 ** 2)).toBe('820 MB');
    expect(formatBytes(1.5 * 1024 ** 3)).toBe('1.5 GB');
  });
  it('only tints memory that is worth noticing', () => {
    expect(memoryTone(2 * 1024 ** 3)).toBe('normal');
    expect(memoryTone(3 * 1024 ** 3)).toBe('high');
    expect(memoryTone(7 * 1024 ** 3)).toBe('critical');
  });
  it('counts agents that are working or starting, not idle ones', () => {
    expect(countWorkingAgents({ a: 'working', b: 'creating', c: 'idle', d: 'ready' })).toBe(2);
  });
});
