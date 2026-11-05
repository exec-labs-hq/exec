import { describe, expect, it } from 'vitest';

import { keepAwakeLabel, parseKeepAwakeMode, shouldStayAwake } from '../model/keep-awake.js';

describe('keep awake', () => {
  it('falls back to off for anything unknown, including the old stored values', () => {
    expect(parseKeepAwakeMode(null)).toBe('off');
    expect(parseKeepAwakeMode('always')).toBe('off');
    expect(parseKeepAwakeMode('auto')).toBe('auto');
  });
  it('stays awake only when the mode and agent activity call for it', () => {
    expect(shouldStayAwake('off', 3)).toBe(false);
    expect(shouldStayAwake('auto', 0)).toBe(false);
    expect(shouldStayAwake('auto', 1)).toBe(true);
    expect(shouldStayAwake('on', 0)).toBe(true);
  });
  it('names the modes On, Agent and Off', () => {
    expect(['on', 'auto', 'off'].map((mode) => keepAwakeLabel(mode as 'on'))).toEqual(['On', 'Agent', 'Off']);
  });
});
