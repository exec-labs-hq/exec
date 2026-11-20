import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { BotProjectPicker } from '../components/BotProjectPicker.js';

const get = vi.hoisted(() => vi.fn());
const create = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/harness/personal-identity.js', () => ({ harnessPersonalIdentityGet: get, harnessPersonalIdentityUpdate: vi.fn() }));
vi.mock('../components/BotCreationProvider.js', () => ({ useBotCreation: () => create }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of cleanups.splice(0)) await stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function mount(selectedBotId: string | null = null) {
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host); const submit = vi.fn();
  const props = { open: true, onOpenChange: vi.fn(), compact: false, bots: [], projects: [], selectedBotId,
    selectedProjectId: null, accountId: 'account', hasMoreBots: false, onLoadMoreBots: vi.fn(),
    onChooseBot: vi.fn(), onChooseProject: vi.fn(), onCreating: vi.fn(), agent: null };
  await act(async () => root.render(<form onSubmit={event => { event.preventDefault(); submit(); }}>
    <BotProjectPicker {...props} /><button type="submit">Send draft</button>
  </form>));
  cleanups.push(async () => { await act(async () => root.unmount()); host.remove(); });
  return { host, props, submit };
}

test('Enter in destination search never submits the surrounding prompt form', async () => {
  const view = await mount();
  const search = view.host.querySelector<HTMLInputElement>('input')!;
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  await act(async () => {
    search.dispatchEvent(enter);
    if (!enter.defaultPrevented) search.form?.requestSubmit();
  });
  expect(enter.defaultPrevented).toBe(true);
  expect(view.submit).not.toHaveBeenCalled();
  expect(view.props.onChooseBot).not.toHaveBeenCalled();
});

test('a selected bot beyond the loaded page retains its canonical name and icon', async () => {
  get.mockResolvedValue({ ok: true, identity: { conversationId: 'older-bot', title: 'Research partner',
    appearance: { preset: 'violet', isDefault: false } } });
  const view = await mount('older-bot');
  expect(view.host.querySelector('[aria-label="Prompt destination: Research partner"]')).not.toBeNull();
  expect(view.host.querySelector('[data-preset="violet"]')).not.toBeNull();
  expect(get).toHaveBeenCalledExactlyOnceWith('older-bot');
});

test('the footer divider spans the popup while search and rows retain their own padding', async () => {
  const view = await mount();
  const popup = view.host.querySelector('[role=dialog]');
  expect(popup?.className.split(/\s+/).some(value => /^(p|px)-/.test(value))).toBe(false);
  const action = [...view.host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === 'Create bot');
  expect(action?.parentElement?.parentElement).toBe(popup);
  expect(action?.parentElement?.className).toContain('border-t');
  expect(action?.className).not.toContain('border-t');
  await act(async () => action?.click());
  expect(view.props.onCreating).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledExactlyOnceWith('composer', {agent:null});
  expect(view.props.onOpenChange).toHaveBeenCalledWith(false);
  expect(view.submit).not.toHaveBeenCalled();
});

test('the prompt popup uses the available height and flips when the other side has more room', async () => {
  vi.stubGlobal('innerHeight', 300);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 180, 120, 24));
  const view = await mount();
  const popup = view.host.querySelector<HTMLElement>('[role=dialog]')!;
  expect(popup.style.maxHeight).toBe('130px');
  expect(popup.classList).toContain('bottom-full');
  expect(popup.querySelector('.overflow-y-auto')?.classList).toContain('min-h-0');

  vi.stubGlobal('innerHeight', 500);
  await act(async () => window.dispatchEvent(new Event('resize')));
  expect(popup.style.maxHeight).toBe('216px');
  expect(popup.classList).toContain('top-full');
});
