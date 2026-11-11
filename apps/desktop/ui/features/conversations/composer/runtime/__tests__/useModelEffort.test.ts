import { beforeEach, expect, test, vi } from 'vitest';
import type { HarnessModel } from '../../../../../../../../packages/core/src/harness-host/protocol.js';

const model: HarnessModel = {
  id: 'sonnet', displayName: 'Sonnet', isDefault: true,
  efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }], defaultEffort: 'medium',
};

beforeEach(() => { window.localStorage.clear(); vi.resetModules(); });

test('the effort to send is the one chosen for that model, else the model\'s own default, else none', async () => {
  const { currentModelEffort, setModelEffort } = await import('../useModelEffort.js');
  expect(currentModelEffort(model)).toBe('medium');
  setModelEffort('sonnet', 'high');
  expect(currentModelEffort(model)).toBe('high');
  expect(currentModelEffort({ ...model, id: 'other' })).toBe('medium');
  expect(currentModelEffort({ id: 'plain', displayName: 'Plain', isDefault: false })).toBeNull();
  expect(currentModelEffort(null)).toBeNull();
  expect(currentModelEffort(undefined)).toBeNull();
});

test('a chosen effort the model no longer offers falls back to its default instead of being sent', async () => {
  const { currentModelEffort, setModelEffort } = await import('../useModelEffort.js');
  setModelEffort('sonnet', 'ultra');
  expect(currentModelEffort(model)).toBe('medium');
});
