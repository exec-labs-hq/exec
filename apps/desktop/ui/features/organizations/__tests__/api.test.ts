import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview keeps all core organization commands cloud-unavailable', async () => {
  const api = await import('../api.js');
  const error = {
    code: 'cloud_unavailable',
    message: "Couldn't load your workspace. Try again.",
    retryable: true,
    suggestedAction: { kind: 'retry', label: 'Try again' },
  };

  await expect(api.organizationBootstrap()).rejects.toEqual(error);
  await expect(api.organizationCreate('Exec', 'key_1')).rejects.toEqual(error);
  await expect(api.organizationGet('org_1')).rejects.toEqual(error);
  await expect(api.organizationUpdate('org_1', 'Exec', 'key_2')).rejects.toEqual(error);
  await expect(api.organizationArchive('org_1')).rejects.toEqual(error);
  await expect(api.organizationMutationGet('operation_1')).rejects.toEqual(error);
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native core organization API preserves command literals and snake_case payloads', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../api.js');

  await api.organizationBootstrap();
  await api.organizationCreate('Exec', 'key_1');
  await api.organizationGet('org_1');
  await api.organizationUpdate('org_1', 'Exec Engineering', 'key_2');
  await api.organizationArchive('org_1');
  await api.organizationMutationGet('operation_1');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['organization_bootstrap'],
    ['organization_create', { name: 'Exec', idempotency_key: 'key_1' }],
    ['organization_get', { organization_id: 'org_1' }],
    ['organization_update', { organization_id: 'org_1', name: 'Exec Engineering', idempotency_key: 'key_2' }],
    ['organization_archive', { organization_id: 'org_1' }],
    ['organization_mutation_get', { operation_id: 'operation_1' }],
  ]);
});
