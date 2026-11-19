import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { useBotCreationModels, type BotModelHarness } from '../runtime/useBotCreationModels.js';

const load = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/harness/catalog.js', () => ({ getHarnessModels: load }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let seen: ReturnType<typeof useBotCreationModels>;
const model = (id: string): HarnessModel => ({ id, displayName: id, isDefault: true });
const agent = (id: string, models: HarnessModel[] = []): BotModelHarness => ({ harnessId: id, models, capabilities: { modelSelection: 'new_session' } });
interface Props { accountId: string | null; scopeId: string | null; harness: BotModelHarness | null }
function Probe({accountId, scopeId, harness}: Props): null { seen = useBotCreationModels(accountId, scopeId, harness); return null; }
const show = async (harness: BotModelHarness | null, accountId: string | null = 'account', scopeId: string | null = 'scope') => {
  await act(async () => root.render(<Probe {...{harness, accountId, scopeId}} />));
};
beforeEach(() => { root = createRoot(document.createElement('div')); load.mockReset(); });
afterEach(async () => { await act(async () => root.unmount()); });

test('listed models and native-default-only agents need no discovery process', async () => {
  await show(agent('a', [model('m')]));
  expect(seen.models.map(item => item.id)).toEqual(['m']);
  expect(seen.loading).toBe(false);
  await show({ ...agent('native'), capabilities: { modelSelection: 'native_default_only' } });
  expect(seen.selectable).toBe(false);
  expect(load).not.toHaveBeenCalled();
});

test('switching agents hides the old catalog immediately and discards its late response', async () => {
  const resolve: Record<string, (value: {models: HarnessModel[]}) => void> = {};
  load.mockImplementation((_scope: string, id: string) => new Promise(done => { resolve[id] = done; }));
  await show(agent('a'));
  await show(agent('b'));
  expect(seen.loading).toBe(true);
  await act(async () => resolve.a?.({ models: [model('old')] }));
  expect(seen.models).toEqual([]);
  await act(async () => resolve.b?.({ models: [model('new')] }));
  expect(seen.models.map(item => item.id)).toEqual(['new']);
  expect(load.mock.calls).toEqual([['scope','a'], ['scope','b']]);
});

test('an account or scope change fences even a response for the same agent', async () => {
  const finish: Array<(value: {models: HarnessModel[]}) => void> = [];
  load.mockImplementation(() => new Promise(done => { finish.push(done); }));
  await show(agent('a'));
  await show(agent('a'), 'other-account', 'other-scope');
  await act(async () => finish[0]?.({ models: [model('foreign')] }));
  expect(seen.models).toEqual([]);
  await act(async () => finish[1]?.({ models: [model('owned')] }));
  expect(seen.models.map(item => item.id)).toEqual(['owned']);
});

test('a failed discovery is retryable and never becomes an idle retry loop', async () => {
  load.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ models: [model('recovered')] });
  await show(agent('a'));
  expect(seen.error).toContain("Couldn't load models");
  await show(agent('a'));
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => seen.retry());
  expect(seen.error).toBeNull();
  expect(seen.models[0]?.id).toBe('recovered');
  expect(load).toHaveBeenCalledTimes(2);
});

test('without an authenticated scope nothing is discovered', async () => {
  await show(agent('a'), null, null);
  expect(load).not.toHaveBeenCalled();
  expect(seen.loading).toBe(false);
});
