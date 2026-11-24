import { afterEach, expect, test, vi } from 'vitest';

const call = vi.hoisted(() => vi.fn());
vi.mock('../../client.js', () => ({ invokeFinite: call }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('personal metadata preserves absent versus reset patches and never supplies an account', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  call.mockResolvedValue({ ok: false, code: 'unavailable' });
  const api = await import('../personal-identity.js');
  await api.harnessPersonalIdentityGet('bot-a');
  await api.harnessPersonalIdentityUpdate('bot-a', { title: 'Research' });
  await api.harnessPersonalIdentityUpdate('bot-a', { appearance: null });
  expect(call.mock.calls).toEqual([
    ['harness_personal_identity_get', { conversation_id: 'bot-a' }],
    ['harness_personal_identity_update', { conversation_id: 'bot-a', patch: { title: 'Research' } }],
    ['harness_personal_identity_update', { conversation_id: 'bot-a', patch: { appearance: null } }],
  ]);
});

test('bounded destination search retains query mode and opaque cursor and passes truncation through', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const truncated = { items: [], nextCursor: 'opaque-cursor' };
  call.mockResolvedValue(truncated);
  const api = await import('../personal-identity.js');
  const query = { query: 'Research', match: 'exact' as const, cursor: 'opaque', limit: 2 };
  await expect(api.harnessPersonalDestinationPage(query)).resolves.toBe(truncated);
  expect(call).toHaveBeenCalledWith('harness_personal_destination_page', query);
});

test('browser previews do not create fictional persisted bots or invoke the host', async () => {
  const api = await import('../personal-identity.js');
  await expect(api.harnessPersonalIdentityGet('bot-a')).resolves.toEqual({ ok: false, code: 'unavailable' });
  await expect(api.harnessPersonalIdentityUpdate('bot-a', { title: 'Research' })).resolves.toEqual({ ok: false, code: 'unavailable' });
  await expect(api.harnessPersonalDestinationPage()).resolves.toEqual({ items: [], nextCursor: null });
  expect(call).not.toHaveBeenCalled();
});

test('bot setup crosses the finite native boundary with an explicit stable creation identity', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const api = await import('../personal-identity.js');
  const request = { conversation_id: 'retry-id', harness_id: 'codex', model_id: null,
    title: 'Research', description: 'Find reliable sources.', appearance: 'teal' as const };
  await api.harnessPersonalBotCreate(request);
  expect(call).toHaveBeenCalledExactlyOnceWith('harness_personal_bot_create', {
    conversation_id: 'retry-id', harness_id: 'codex', model_id: null,
    title: 'Research', description: 'Find reliable sources.', appearance: 'teal',
  });
});
