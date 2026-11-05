import { describe, expect, it } from 'vitest';

import { parseKeepAwakeMode, shouldStayAwake } from '../model/keep-awake.js';

describe('keep awake', () => {
  it('falls back to off for anything unknown', () => {
    expect(parseKeepAwakeMode(null)).toBe('off');
    expect(parseKeepAwakeMode('bogus')).toBe('off');
    expect(parseKeepAwakeMode('agents')).toBe('agents');
  });
  it('stays awake only when the mode and agent activity call for it', () => {
    expect(shouldStayAwake('off', 3)).toBe(false);
    expect(shouldStayAwake('agents', 0)).toBe(false);
    expect(shouldStayAwake('agents', 1)).toBe(true);
    expect(shouldStayAwake('always', 0)).toBe(true);
  });
});
