import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AvailableHarness } from '../../../entities/harness/model/inventory.js';
import { AppTheme } from '../../../components/AppTheme.js';
import { currentModelEffort } from '../../conversations/model-effort-public.js';
import { BotCreationEnginePicker, type BotCreationAgent } from '../components/BotCreationEnginePicker.js';

const load = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/harness/catalog.js', () => ({ getHarnessModels: load }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); load.mockReset(); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const agent = (id: string, nativeDefaultOnly = false): AvailableHarness => ({
  harnessId: id, displayName: id.toUpperCase(), tier: 'A', detected: true, readiness: 'ready', adapterVersion: 'test', configuration: [],
  capabilities: { authentication: 'none', modelSelection: nativeDefaultOnly ? 'native_default_only' : 'new_session',
    commandDiscovery: 'none', executableCommands: false, approvals: 'none', persistentSessions: true, interrupt: true,
    questions: false, pluginsOrExtensions: false, terminalAssistantContract: 'optional', nativeReconciliation: 'none' },
  models: nativeDefaultOnly ? [] : [{ id: `${id}:default`, displayName: `${id} Default`, isDefault: true },
    { id: `${id}:fast`, displayName: `${id} Fast`, isDefault: false }],
});
const combos = (): HTMLButtonElement[] => [...host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup=listbox]')];
const option = (label: string) => [...document.querySelectorAll<HTMLElement>('[role=option]')].find(item => item.textContent?.includes(label));

test('setup defaults remain visible and both selectors preserve exact engine/model choices', async () => {
  const changed = vi.fn();
  function Probe(): React.JSX.Element {
    const [value, setValue] = useState<BotCreationAgent>({ harnessId: 'a', modelId: null });
    return <BotCreationEnginePicker accountId="account" scopeId="scope" inventory={[agent('a'),agent('b')]} value={value}
      onChange={next => { changed(next); setValue(next); }} />;
  }
  await act(async () => root.render(<AppTheme><Probe /></AppTheme>));
  expect(combos()).toHaveLength(2);
  expect(combos()[0]?.getAttribute('aria-label')).toBe('Coding agent: A');
  expect(combos()[1]?.getAttribute('aria-label')).toBe('Model: Default model');
  expect(combos()[0]?.textContent).toContain('A');
  expect(combos()[1]?.textContent).toContain('Default model');
  await act(async () => combos()[0]?.click());
  expect(document.querySelector('[role=listbox][aria-label="Choose coding agent"]')).not.toBeNull();
  await act(async () => option('B')?.click());
  expect(changed).toHaveBeenLastCalledWith({ harnessId: 'b', modelId: null });
  await act(async () => combos()[1]?.click());
  expect(document.querySelector('[role=listbox][aria-label="Choose model"]')).not.toBeNull();
  await act(async () => option('b Fast')?.click());
  expect(changed).toHaveBeenLastCalledWith({ harnessId: 'b', modelId: 'b:fast' });
  await act(async () => combos()[1]?.click());
  await act(async () => option('Default model')?.click());
  expect(changed).toHaveBeenLastCalledWith({ harnessId: 'b', modelId: null });
  expect(load).not.toHaveBeenCalled();
});

test('a native-default-only agent displays its model honestly without starting discovery', async () => {
  const ready = vi.fn();
  await act(async () => root.render(<AppTheme><BotCreationEnginePicker accountId="account" scopeId="scope"
    inventory={[agent('native',true)]} value={{harnessId:'native',modelId:null}} onChange={vi.fn()} onReadyChange={ready} /></AppTheme>));
  expect(combos()[1]?.textContent).toContain('Default model');
  expect(combos()[1]?.disabled).toBe(true);
  await act(async () => combos()[1]?.click());
  expect(combos()[1]?.getAttribute('aria-expanded')).toBe('false');
  expect(ready).toHaveBeenLastCalledWith(true, null);
  expect(load).not.toHaveBeenCalled();
});

test('an unset model stays an explicit native default instead of claiming the first named catalog entry', async () => {
  const changed = vi.fn();
  const selected = { ...agent('a'), models: agent('a').models.map(model => ({ ...model, isDefault: false })) };
  await act(async () => root.render(<AppTheme><BotCreationEnginePicker accountId="account" scopeId="scope"
    inventory={[selected]} value={{ harnessId: 'a', modelId: null }} onChange={changed} /></AppTheme>));
  expect(combos()[1]?.textContent).toContain('Default model');
  expect(combos()[1]?.textContent).not.toContain('a Default');
  await act(async () => combos()[1]?.click());
  await act(async () => option('a Default')?.click());
  expect(changed).toHaveBeenLastCalledWith({ harnessId: 'a', modelId: 'a:default' });
});

test('a catalog failure blocks creation readiness and provides an explicit retry', async () => {
  const ready = vi.fn();
  load.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({models:[]});
  const selected = { ...agent('a'), models: [] };
  await act(async () => root.render(<AppTheme><BotCreationEnginePicker accountId="account" scopeId="scope"
    inventory={[selected]} value={{harnessId:'a',modelId:null}} onChange={vi.fn()} onReadyChange={ready} /></AppTheme>));
  expect(host.querySelector('[role=alert]')?.textContent).toContain("Couldn't load models");
  expect(ready).toHaveBeenLastCalledWith(false, null);
  const retry = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Retry');
  await act(async () => retry?.click());
  expect(host.querySelector('[role=alert]')).toBeNull();
  expect(ready).toHaveBeenLastCalledWith(true, null);
  expect(load).toHaveBeenCalledTimes(2);
});

test('setup stages a supported effort without changing the shared model preference', async () => {
  const model = { id: 'create-effort-model', displayName: 'Reasoning model', isDefault: true,
    efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' };
  const selected = { ...agent('a'), models: [model] };
  const ready = vi.fn();
  await act(async () => root.render(<AppTheme><BotCreationEnginePicker accountId="account" scopeId="scope"
    inventory={[selected]} value={{ harnessId: 'a', modelId: model.id }} onChange={vi.fn()} onReadyChange={ready} /></AppTheme>));
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Reasoning effort: Low"]');
  expect(trigger).not.toBeNull();
  await act(async () => trigger?.click());
  const slider = document.querySelector('[role=slider]');
  await act(async () => slider?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(ready).toHaveBeenLastCalledWith(true, { modelId: model.id, effort: 'high' });
  expect(currentModelEffort(model)).toBe('low');
});
