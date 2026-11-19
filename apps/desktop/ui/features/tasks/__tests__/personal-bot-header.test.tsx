import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PersonalBotHeader, type PersonalBotBinding } from '../components/PersonalBotHeader.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const binding = (onTalk: () => void): PersonalBotBinding => ({
  accountId: 'account', identity: { conversationId: 'bot-a', title: 'Research', appearance: { preset: 'coral', isDefault: false } },
  port: { get: vi.fn(), update: vi.fn() }, onSaved: vi.fn(), onTalk,
});

test('Talk is explicit and independent of rendering, editing and navigation', async () => {
  const talk = vi.fn();
  await act(async () => root.render(<PersonalBotHeader binding={binding(talk)} />));
  expect(talk).not.toHaveBeenCalled();
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Talk to Research"]');
  expect(trigger).not.toBeNull();
  await act(async () => trigger?.click());
  expect(talk).toHaveBeenCalledOnce();
  expect(host.querySelector('[data-preset=coral]')).not.toBeNull();
  expect(host.querySelector('[aria-label="Edit Research"]')).not.toBeNull();
});

test('read-only bots offer neither Talk nor identity changes', async () => {
  const talk = vi.fn();
  await act(async () => root.render(<PersonalBotHeader binding={{ ...binding(talk), readOnly: true }} />));
  expect(host.querySelector('button')).toBeNull();
  expect(talk).not.toHaveBeenCalled();
});
