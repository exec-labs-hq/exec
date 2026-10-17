import { afterEach, expect, test } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

const hosts: PlaywrightTauriHost[] = [];
afterEach(async () => { await Promise.all(hosts.splice(0).map((host) => host.dispose())); });
function fixture() { const host = new PlaywrightTauriHost(); hosts.push(host); return host; }
const identity = { thread_id: 'wt-main', slug: 'architecture-overview', draft: false };

test('opening a historical artifact serves its immutable file list and bytes', async () => {
  const host = fixture();
  const historical = await host.invoke('console', 'artifact_project_open', { ...identity, version_id: 'v1' });
  expect(historical).toMatchObject({ currentVersion: 2, activeVersionId: 'v1', servedVersionId: 'v1', files: ['index.html'] });
  expect(await host.invoke('console', 'artifact_project_read_file', { ...identity, path: 'index.html', version_id: 'v1' })).toMatchObject({ content: expect.stringContaining('Architecture Overview v1') });
});

test('restoring a historical artifact creates a new version containing that exact snapshot', async () => {
  const host = fixture();
  const before = await host.invoke('console', 'artifact_project_read_file', { ...identity, path: 'index.html', version_id: 'v2' });
  expect(before).toMatchObject({ content: expect.stringContaining('Interactive metric chart') });
  const old = await host.invoke('console', 'artifact_project_read_file', { ...identity, path: 'index.html', version_id: 'v1' });
  expect(await host.invoke('console', 'artifact_project_restore', { ...identity, version_id: 'v1' })).toMatchObject({ id: 'v3', number: 3, files: ['index.html'] });
  expect(await host.invoke('console', 'artifact_project_open', identity)).toMatchObject({ currentVersion: 3, activeVersionId: 'v3', servedVersionId: null, files: ['index.html'] });
  expect(await host.invoke('console', 'artifact_project_read_file', { ...identity, path: 'index.html', version_id: 'v3' })).toEqual(old);
  expect(await host.invoke('console', 'artifact_project_read_file', { ...identity, path: 'index.html', version_id: 'v2' })).toEqual(before);
});

test('unknown artifact versions cannot silently serve live bytes or create a version', async () => {
  const host = fixture();
  await expect(host.invoke('console', 'artifact_project_open', { ...identity, version_id: 'v404' })).rejects.toBeTruthy();
  await expect(host.invoke('console', 'artifact_project_restore', { ...identity, version_id: 'v404' })).rejects.toBeTruthy();
  expect(await host.invoke('console', 'artifact_project_open', identity)).toMatchObject({ currentVersion: 2 });
});
