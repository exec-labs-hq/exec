import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AppTheme } from '../../../components/AppTheme.js';
import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { currentModelEffort, setModelEffort } from '../../conversations/model-effort-public.js';
import { PersonalBotHeader } from '../components/PersonalBotHeader.js';
import { PersonalBotIdentityDialog } from '../components/PersonalBotIdentityDialog.js';
import { useBotEffortDraft } from '../runtime/useBotEffortDraft.js';

const native = vi.hoisted(() => ({ models: vi.fn(), get: vi.fn(), update: vi.fn() }));
vi.mock('../../../platform/tauri/harness/catalog.js', () => ({ getHarnessModels: native.models }));
vi.mock('../../../platform/tauri/harness/personal-identity.js', () => ({
  harnessPersonalIdentityGet: native.get, harnessPersonalIdentityUpdate: native.update,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const model: HarnessModel = { id: 'edit-effort-model', displayName: 'GPT-6.2', isDefault: true,
  efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }], defaultEffort: 'medium' };
const engine = { scopeId: 'owned-scope', harnessId: 'codex', modelId: model.id };
const identity = { conversationId: 'bot-a', title: 'Research partner', description: 'Use evidence.',
  appearance: { preset: 'teal' as const, isDefault: false } };
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  native.models.mockResolvedValue({ op: 'models.list', harnessId: 'codex', models: [model] });
  native.get.mockResolvedValue({ ok: true, identity: { ...identity, ...engine } });
  setModelEffort(model.id, 'medium');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === text);
const effortTrigger = () => document.querySelector<HTMLButtonElement>('[aria-label^="Reasoning effort:"]');
async function chooseHigh() {
  const selector = effortTrigger();
  expect(selector?.textContent).toContain('Medium');
  expect(selector?.querySelector('[data-bars="3"][data-lit="2"]')).not.toBeNull();
  await act(async () => selector?.click());
  const meter = document.querySelector('[role=slider]');
  expect(meter?.getAttribute('aria-valuetext')).toBe('Medium');
  await act(async () => meter?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(meter?.getAttribute('aria-valuetext')).toBe('High');
}

test.each(['header', 'sidebar'])('the %s editor stages effort and Save synchronizes the shared composer/Voice preference', async entry => {
  const saved = vi.fn();
  await act(async () => root.render(<AppTheme>{entry === 'header'
    ? <PersonalBotHeader binding={{ accountId: 'account', identity, engine,
      port: { get: native.get, update: native.update }, onSaved: saved }} />
    : <PersonalBotIdentityDialog accountId="account" conversationId="bot-a" onSaved={saved} onClose={vi.fn()} />
  }</AppTheme>));
  if (entry === 'header') await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Edit Research partner"]')?.click());
  expect(native.models).toHaveBeenCalledWith('owned-scope', 'codex');
  expect(document.body.textContent).toContain('across bots and projects');
  await chooseHigh();
  expect(currentModelEffort(model)).toBe('medium');
  expect(button('Save changes')?.disabled).toBe(false);
  await act(async () => button('Save changes')?.click());
  expect(currentModelEffort(model)).toBe('high');
  expect(native.update).not.toHaveBeenCalled();
  expect(saved).toHaveBeenCalledOnce();
});

test('cancelling an effort change preserves the existing preference', async () => {
  await act(async () => root.render(<AppTheme><PersonalBotHeader binding={{ accountId: 'account', identity, engine,
    port: { get: native.get, update: native.update }, onSaved: vi.fn() }} /></AppTheme>));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Edit Research partner"]')?.click());
  await chooseHigh();
  await act(async () => button('Cancel')?.click());
  expect(currentModelEffort(model)).toBe('medium');
  expect(effortTrigger()).toBeNull();
});

test('a menu floating beyond the dialog frame is still part of the bot editor', async () => {
  await act(async () => root.render(<AppTheme><PersonalBotHeader binding={{ accountId: 'account', identity, engine,
    port: { get: native.get, update: native.update }, onSaved: vi.fn() }} /></AppTheme>));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Edit Research partner"]')?.click());
  await act(async () => effortTrigger()?.click());
  const popup = document.querySelector('[role=slider]')?.closest('[popover]');
  const dialog = popup?.closest('dialog');
  expect(popup).not.toBeNull();
  expect(dialog).not.toBeNull();
  const clickOutsideBounds = (target: Element | null | undefined) => act(async () => {
    for (const type of ['pointerdown', 'pointerup']) {
      target?.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: -10, clientY: -10 }));
    }
  });
  await clickOutsideBounds(popup);
  expect(effortTrigger()).not.toBeNull();
  await clickOutsideBounds(dialog);
  expect(effortTrigger()).toBeNull();
});

test('late catalogs and unsaved effort cannot cross account or bot ownership', async () => {
  let finish!: (value: { models: HarnessModel[] }) => void;
  native.models.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  let state!: ReturnType<typeof useBotEffortDraft>;
  function Probe({ account, id }: { account: string; id: string }) {
    state = useBotEffortDraft(account, id, engine); return null;
  }
  await act(async () => root.render(<Probe account="old" id="bot-a" />));
  await act(async () => root.render(<Probe account="current" id="bot-b" />));
  act(() => state.setEffort('high'));
  expect(state.effort).toBe('high');
  await act(async () => finish({ models: [{ ...model, id: 'stale-model' }] }));
  expect(state.model?.id).toBe(model.id);
  await act(async () => root.render(<Probe account="next" id="bot-c" />));
  expect(state.effort).toBe('medium');
  expect(state.dirty).toBe(false);
  act(() => setModelEffort(model.id, 'low'));
  expect(state.effort).toBe('low');
});

test('models without an effort ladder offer no fabricated effort selector', async () => {
  native.models.mockResolvedValue({ models: [{ ...model, efforts: [] }] });
  await act(async () => root.render(<AppTheme><PersonalBotIdentityDialog accountId="account" conversationId="bot-a"
    onSaved={vi.fn()} onClose={vi.fn()} /></AppTheme>));
  expect(document.body.textContent).toContain('manages its own reasoning effort');
  expect(effortTrigger()).toBeNull();
});

test('catalog discovery can be retried without blocking identity editing or inventing options', async () => {
  native.models.mockRejectedValueOnce(new Error('offline'));
  await act(async () => root.render(<AppTheme><PersonalBotIdentityDialog accountId="account" conversationId="bot-a"
    onSaved={vi.fn()} onClose={vi.fn()} /></AppTheme>));
  expect(document.querySelector('[role=alert]')?.textContent).toContain("Couldn't load models");
  expect(effortTrigger()).toBeNull();
  expect(document.querySelector<HTMLInputElement>('input')?.disabled).toBe(false);
  await act(async () => button('Retry')?.click());
  expect(native.models).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(effortTrigger()?.textContent).toContain('Medium');
});
