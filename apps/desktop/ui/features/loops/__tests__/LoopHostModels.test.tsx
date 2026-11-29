import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { applyHostChangeToDraft, emptyDraft, type LoopDraft } from '../model/loop-configuration.js';
import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { useLoopConfigurationOptions } from '../runtime/useLoopConfigurationOptions.js';

const mocks = vi.hoisted(() => ({ inventory: vi.fn(), models: vi.fn() }));
vi.mock('../../../platform/tauri/harness/catalog.js', () => ({
  getHarnessInventory: mocks.inventory,
  getRepositoryHarnessModels: mocks.models,
}));
vi.mock('../../plans/public.js', () => ({
  planBoardList: async () => ({ items: [] }),
}));

const localHost = 'local';
const remoteHost = 'ssh_0123456789abcdef';
const localProject = 'repo-local';
const remoteProject = `${remoteHost}__repo-remote`;
const projects = [{ id: localProject }, { id: remoteProject }] as Repository[];
const agent = (harnessId: string) => ({
  harnessId, displayName: harnessId, enabled: true, readiness: 'ready', supportsLoops: true,
});

let container: HTMLDivElement;
let root: Root;
let snapshot: ReturnType<typeof useLoopConfigurationOptions>;
let draft: LoopDraft;
let selectHost: (nextHostId: string) => void;

function Probe(): null {
  const [value, setValue] = useState(() => emptyDraft(localProject));
  draft = value;
  snapshot = useLoopConfigurationOptions(value, false, (patch) => setValue((current) => ({ ...current, ...patch })));
  selectHost = (nextHostId) => setValue((current) => applyHostChangeToDraft(current, nextHostId, projects));
  return null;
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.resetAllMocks();
});

test('Run on replaces Mac harnesses and models with the selected SSH host inventory', async () => {
  const remoteInventory = Promise.withResolvers<{ items: ReturnType<typeof agent>[] }>();
  const localModels = Promise.withResolvers<{ models: HarnessModel[] }>();
  const linuxModel: HarnessModel = { id: 'linux-model', displayName: 'Linux model', isDefault: true };
  mocks.inventory.mockImplementation(async (_harnessId, hostId = localHost) => (
    hostId === remoteHost ? remoteInventory.promise : { items: [agent('codex')] }
  ));
  mocks.models.mockImplementation(async (_repositoryId, _harnessId, hostId = localHost) => (
    hostId === remoteHost ? { models: [linuxModel] } : localModels.promise
  ));

  await act(async () => root.render(<Probe />));
  expect(draft.settings?.harnessId).toBe('codex');
  await act(async () => selectHost(remoteHost));
  expect(snapshot.eligible).toEqual([]);
  expect(draft.settings?.harnessId).toBeNull();

  await act(async () => {
    remoteInventory.resolve({ items: [agent('pi')] });
    localModels.resolve({ models: [{ id: 'mac-model', displayName: 'Mac model', isDefault: true }] });
  });

  expect(mocks.inventory).toHaveBeenLastCalledWith(undefined, remoteHost);
  expect(mocks.models).toHaveBeenLastCalledWith(remoteProject, 'pi', remoteHost);
  expect(snapshot.eligible.map((item) => item.harnessId)).toEqual(['pi']);
  expect(draft.settings).toMatchObject({ harnessId: 'pi', modelId: null, effort: null });
  expect(snapshot.models).toEqual([linuxModel]);
});
