import { describe, expect, it } from 'vitest';

import { toNativeEvent } from '../wire.js';

describe('native log wire', () => {
  it('maps a known message to an id and keeps only approved typed fields', () => {
    const wire = toNativeEvent({
      level: 'warn',
      component: 'ipc',
      message: 'command failed',
      fields: JSON.stringify({ command: 'open_x', code: 'sentinel code', retryable: true, note: 'sentinel', error: { name: 'Error', code: 'e1', extra: 'sentinel' } }),
    });
    expect(wire).toEqual({
      level: 'warn',
      component: 'ipc',
      event: 'ipc_command_failed',
      fields: { command: 'open_x', retryable: true, errorName: 'Error', errorCode: 'e1' },
    });
  });

  it('never forwards free-form message text', () => {
    const wire = toNativeEvent({ level: 'error', component: 'auth', message: 'sentinel free text' });
    expect(wire).toEqual({ level: 'error', component: 'auth', event: 'unspecified' });
  });
});
