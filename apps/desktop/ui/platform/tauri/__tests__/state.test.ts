import { afterEach, expect, expectTypeOf, test, vi } from 'vitest';
import { devEmit } from '../dev-bus.js';
import { getState, type InitialState } from '../state.js';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview replays the latest state with the existing safe defaults', async () => {
  const state = { state: 'thinking' as const, mode: 'hands_free' as const, session_id: 'session_1' };
  devEmit('state:changed', state);
  const api = await import('../state.js');

  await expect(api.getState()).resolves.toEqual({ state, error: null, muted: false });
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native initial state uses the existing finite get_state command', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const expected = {
    state: null,
    error: { kind: 'boot', message: 'Unable to start.', transient: false },
    muted: true,
  } satisfies InitialState;
  mocks.invokeFinite.mockResolvedValue(expected);
  const api = await import('../state.js');

  await expect(api.getState()).resolves.toEqual(expected);
  expect(mocks.invokeFinite).toHaveBeenCalledWith('get_state');
});

test('typed state client preserves the initial state DTO', () => {
  expectTypeOf<Awaited<ReturnType<typeof getState>>>().toEqualTypeOf<InitialState>();
});
