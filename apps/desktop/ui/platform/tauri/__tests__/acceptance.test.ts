import { afterEach, expect, expectTypeOf, test, vi } from 'vitest';
import type { CommandAcceptance } from '../acceptance.js';
import type { VoiceInputAcceptance } from '../voice.js';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview preserves generic command labels and payloads', async () => {
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const { invokeAcceptedCommand } = await import('../acceptance.js');

  await invokeAcceptedCommand('memory_search', { query: 'release status' });

  expect(debug).toHaveBeenCalledWith('[ui-dev] memory_search', { query: 'release status' });
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('accepted and coalesced finite commands both complete', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValueOnce('accepted').mockResolvedValueOnce('coalesced');
  const { invokeAcceptedCommand } = await import('../acceptance.js');

  await expect(invokeAcceptedCommand('memory_get', { id: 'memory_1' })).resolves.toBeUndefined();
  await expect(invokeAcceptedCommand('memory_get_stats')).resolves.toBeUndefined();
  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['memory_get', { id: 'memory_1' }],
    ['memory_get_stats', undefined],
  ]);
});

test('an explicit rejection preserves the existing terminal error', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue('rejected');
  const { invokeAcceptedCommand } = await import('../acceptance.js');

  await expect(invokeAcceptedCommand('memory_delete', { id: 'memory_1' })).rejects.toThrow(
    'Exec couldn’t complete that action. Try again.',
  );
});

test('VoiceInputAcceptance remains the generic acceptance type', () => {
  expectTypeOf<VoiceInputAcceptance>().toEqualTypeOf<CommandAcceptance>();
});
