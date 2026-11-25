import { describe, expect, it } from 'vitest';

import * as resourcesPublic from '../public.js';
import * as keepAwakeModule from '../model/keep-awake.js';
import { keepAwakeLabel, nextKeepAwakeMode, parseKeepAwakeMode, shouldStayAwake } from '../model/keep-awake.js';

describe('keep awake', () => {
  it('starts on Agent unless the person chose otherwise, including for old stored values', () => {
    expect(parseKeepAwakeMode(null)).toBe('auto');
    expect(parseKeepAwakeMode('always')).toBe('auto');
    expect(parseKeepAwakeMode('off')).toBe('off');
    expect(parseKeepAwakeMode('on')).toBe('on');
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
  it('cycles On, Agent, Off and wraps back to On', () => {
    expect(nextKeepAwakeMode('on')).toBe('auto');
    expect(nextKeepAwakeMode('auto')).toBe('off');
    expect(nextKeepAwakeMode('off')).toBe('on');
  });
  it('reflects actual native hold state in keepAwakeLabel and omits dead title/lid constants', () => {
    expect(keepAwakeLabel('on', false)).toBe('Off');
    expect(keepAwakeLabel('on', true)).toBe('On');
    expect(keepAwakeLabel('auto', true)).toBe('Agent (active)');
    expect(keepAwakeLabel('auto', false)).toBe('Agent');
    expect('KEEP_AWAKE_TITLE' in keepAwakeModule).toBe(false);
    expect('KEEP_AWAKE_LID_NOTE' in keepAwakeModule).toBe(false);
    expect('KEEP_AWAKE_TITLE' in resourcesPublic).toBe(false);
  });
});
