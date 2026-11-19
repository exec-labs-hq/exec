import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import type { HarnessModel } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { AvailableHarness } from '../../../../entities/harness/model/inventory.js';
import type { AgentChoice } from '../../model/destination.js';
import { MAX_MODELS } from '../../model/model-choices.js';
import { usePillModels, type PillModels } from '../usePillModels.js';

const data = vi.hoisted(() => ({ models: [] as HarnessModel[] }));
vi.mock('../useHarnessModels.js', async importOriginal => ({
  ...await importOriginal<typeof import('../useHarnessModels.js')>(), useHarnessModels: () => data.models,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
const named = (id: string): HarnessModel => ({ id, displayName: id, isDefault: false });
async function mount(modelId: string | null, preserve = true, catalog: HarnessModel[] = [named('first'), named('second')]) {
  data.models = catalog;
  const item: AvailableHarness = { harnessId: 'codex', displayName: 'Codex', tier: 'A', detected: true, readiness: 'ready',
    adapterVersion: 'test', configuration: [], models: catalog,
    capabilities: { authentication: 'none', modelSelection: 'new_session', commandDiscovery: 'none', executableCommands: false,
      approvals: 'none', persistentSessions: true, interrupt: true, questions: false, pluginsOrExtensions: false,
      terminalAssistantContract: 'optional', nativeReconciliation: 'none' } };
  const root = createRoot(document.createElement('div'));
  cleanups.push(async () => { await act(async () => root.unmount()); });
  const choose = vi.fn();
  let current!: PillModels;
  function Probe({ agent }: { agent: AgentChoice }) {
    current = usePillModels([item], agent, choose, async () => catalog, true, preserve); return null;
  }
  const render = async (next: string | null) => {
    await act(async () => root.render(<Probe agent={{ harnessId: 'codex', modelId: next }} />));
  };
  await render(modelId);
  return { current: () => current, choose, render };
}

test('an explicit bot model absent from the catalog stays visible and selecting the first replacement really changes it', async () => {
  const view = await mount('retired-model');
  expect(view.current().modelName).toBe('retired-model');
  expect(view.current().offer?.model).toBe('retired-model');
  expect(view.current().offer?.models?.some(model => model.id === 'retired-model')).toBe(true);
  await act(async () => view.current().choose({ kind: 'model', id: 'first' }));
  expect(view.choose).toHaveBeenCalledExactlyOnceWith({ harnessId: 'codex', modelId: 'first' });
});

test('native default is an honest separate option that maps to null without claiming the first named model', async () => {
  const view = await mount(null);
  const nativeDefault = view.current().offer?.models?.find(model => model.name === 'Default model');
  expect(view.current().modelName).toBe('Default model');
  expect(nativeDefault).toBeDefined();
  expect(view.current().offer?.model).toBe(nativeDefault!.id);
  await act(async () => view.current().choose({ kind: 'model', id: nativeDefault!.id }));
  expect(view.choose).not.toHaveBeenCalled();
  await act(async () => view.current().choose({ kind: 'model', id: 'first' }));
  expect(view.choose).toHaveBeenLastCalledWith({ harnessId: 'codex', modelId: 'first' });
  await view.render('first');
  await act(async () => view.current().choose({ kind: 'model', id: nativeDefault!.id }));
  expect(view.choose).toHaveBeenLastCalledWith({ harnessId: 'codex', modelId: null });
});

test('a full catalog retains both native default and an unlisted selected model within the companion cap', async () => {
  const catalog = Array.from({ length: MAX_MODELS }, (_, index) => named(`model-${index}`));
  const view = await mount('outside-the-catalog', true, catalog);
  const models = view.current().offer?.models ?? [];
  expect(models).toHaveLength(MAX_MODELS);
  expect(models.some(model => model.name === 'Default model')).toBe(true);
  expect(models.some(model => model.id === 'outside-the-catalog')).toBe(true);
  expect(new Set(models.map(model => model.id)).size).toBe(MAX_MODELS);
  await act(async () => view.current().choose({ kind: 'model', id: `model-${MAX_MODELS - 1}` }));
  expect(view.choose).not.toHaveBeenCalled();
});

test('native default aliases cannot collide with real model IDs and long bound IDs stay safe for the companion', async () => {
  const catalog = [named('__exec_native_default_0__'), named('__exec_native_default_1__'), named('__exec_bound_model_0__'), named('first')];
  const view = await mount('long'.repeat(50), true, catalog);
  const models = view.current().offer?.models ?? [];
  expect(models.some(model => model.name === 'Default model')).toBe(true);
  expect(models.every(model => [...model.id].length <= 80 && [...model.name].length <= 80)).toBe(true);
  expect(new Set(models.map(model => model.id)).size).toBe(models.length);
  expect(view.current().offer?.model).not.toBe('__exec_native_default_0__');
  await act(async () => view.current().choose({ kind: 'model', id: '__exec_native_default_0__' }));
  expect(view.choose).toHaveBeenCalledExactlyOnceWith({ harnessId: 'codex', modelId: '__exec_native_default_0__' });
});

test('a known bound model keeps its own effort ladder without applying effort to an unknown native default', async () => {
  const model: HarnessModel = { id: 'bound-effort', displayName: 'Bound effort', isDefault: false,
    efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' };
  const view = await mount('bound-effort', true, [model]);
  expect(view.current().offer).toMatchObject({ model: 'bound-effort', effort: 'low' });
  await act(async () => view.current().choose({ kind: 'effort', id: 'high' }));
  expect(view.current().offer?.effort).toBe('high');
  await view.render(null);
  expect(view.current().modelName).toBe('Default model');
  expect(view.current().offer?.effort).toBeUndefined();
});

test('project selection keeps its existing catalog-default fallback and current-row no-op', async () => {
  const view = await mount('retired-model', false);
  expect(view.current().modelName).toBe('first');
  expect(view.current().offer?.model).toBe('first');
  expect(view.current().offer?.models?.some(model => model.name === 'Default model')).toBe(false);
  await act(async () => view.current().choose({ kind: 'model', id: 'first' }));
  expect(view.choose).not.toHaveBeenCalled();
});
