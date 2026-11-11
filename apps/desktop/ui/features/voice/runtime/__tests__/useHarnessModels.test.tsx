import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessModel } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { AvailableHarness } from '../../../../entities/harness/model/inventory.js';
import { rememberedHarnessModels, rememberHarnessModels } from '../../../conversations/harness-catalog-public.js';
import { useHarnessModels } from '../useHarnessModels.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let n = 0;
const fresh = (): string => `agent-${(n += 1)}`;
const item = (harnessId: string, extra: Record<string, unknown> = {}): AvailableHarness => ({
  harnessId, displayName: harnessId.toUpperCase(), models: [], capabilities: { modelSelection: 'new_session' }, ...extra,
}) as unknown as AvailableHarness;
const model = (id: string): HarnessModel => ({ id, displayName: id, isDefault: false, efforts: [{ id: 'low' }] });

type Load = (id: string) => Promise<readonly HarnessModel[]>;
let root: Root;
let seen: readonly HarnessModel[] = [];
function Probe({ agent, load, enabled }: { agent: AvailableHarness | null; load: Load; enabled: boolean }): null {
  seen = useHarnessModels(agent, load, enabled);
  return null;
}
const render = async (agent: AvailableHarness | null, load: Load, enabled = true): Promise<void> => {
  await act(async () => { root.render(<Probe agent={agent} load={load} enabled={enabled} />); });
  await act(async () => { await Promise.resolve(); });
};
beforeEach(() => { root = createRoot(document.createElement('div')); seen = []; });
afterEach(async () => { await act(async () => { root.unmount(); }); });

test('an agent whose inventory lists no models has its catalog read once and shown with its efforts', async () => {
  const id = fresh();
  const load = vi.fn(async () => [model('m1'), model('m2')]);
  await render(item(id), load);
  expect(load.mock.calls).toEqual([[id]]);
  expect(seen.map((m) => m.id)).toEqual(['m1', 'm2']);
  expect(seen[0]?.efforts).toEqual([{ id: 'low' }]);
  await render(item(id), load);
  expect(load).toHaveBeenCalledTimes(1);
});

test('a catalog the Composer already remembered, or the inventory itself lists, is used without a read', async () => {
  const [remembered, listed] = [fresh(), fresh()];
  rememberHarnessModels(remembered, [model('r1')]);
  const load = vi.fn(async () => [model('x')]);
  await render(item(remembered), load);
  expect(seen.map((m) => m.id)).toEqual(['r1']);
  await render(item(listed, { models: [model('l1')] }), load);
  expect(seen.map((m) => m.id)).toEqual(['l1']);
  expect(load).not.toHaveBeenCalled();
});

test('an agent that cannot change its model is never asked and offers no models', async () => {
  const load = vi.fn(async () => [model('x')]);
  await render(item(fresh(), { capabilities: { modelSelection: 'none' } }), load);
  expect(seen).toEqual([]);
  await render(item(fresh(), { capabilities: { modelSelection: 'native_default_only' }, models: [model('hidden')] }), load);
  expect(seen).toEqual([]);
  expect(load).not.toHaveBeenCalled();
});

test('no agent and no live call read nothing', async () => {
  const load = vi.fn(async () => [model('m')]);
  await render(null, load);
  await render(item(fresh()), load, false);
  expect(load).not.toHaveBeenCalled();
  expect(seen).toEqual([]);
});

test('a failed read leaves the agent without models and without an error, and is tried again on the next call', async () => {
  const id = fresh();
  const load = vi.fn<Load>().mockRejectedValueOnce(new Error('down')).mockResolvedValue([model('m')]);
  await render(item(id), load);
  expect(seen).toEqual([]);
  await render(item(id), load);
  expect(load).toHaveBeenCalledTimes(1);
  await render(item(id), load, false);
  await render(item(id), load, true);
  expect(load).toHaveBeenCalledTimes(2);
  expect(seen.map((m) => m.id)).toEqual(['m']);
});

test('an empty answer is not remembered as a catalog', async () => {
  const id = fresh();
  await render(item(id), async () => []);
  expect(seen).toEqual([]);
  expect(rememberedHarnessModels(id)).toEqual([]);
});
