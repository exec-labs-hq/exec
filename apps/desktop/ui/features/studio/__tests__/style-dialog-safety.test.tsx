import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Editor } from '@exec-studio/core/editor';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { onToastDispatchedForTest } from '../../../components/toast.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import * as api from '../../instructions/api/agent-instructions.js';
import { StyleDialog } from '../components/style/StyleDialog.js';
import { writeBrand, type BrandStore } from '../model/brand.js';
import { fakeStore } from './brand-store.js';

vi.mock('../../instructions/api/agent-instructions.js', () => ({ readAgentInstructions: vi.fn(), saveAgentInstructions: vi.fn() }));
const fonts = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/studio/fonts.js', () => ({ studioFontsList: fonts }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const read = vi.mocked(api.readAgentInstructions);
const save = vi.mocked(api.saveAgentInstructions);
const tab = { id: 'tab-1', title: 'Landing', slug: 'landing', threadId: 't1', projectId: 'p1' } as unknown as CanvasWorkspaceTab;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  read.mockReset().mockResolvedValue({ content: 'Calm.', exists: true, sha256: 'sha-calm' });
  save.mockReset().mockResolvedValue({ content: 'Calm.', exists: true, sha256: 'sha-calm-2' });
  fonts.mockReset().mockResolvedValue({ families: [{ family: 'Inter' }, { family: 'Lora' }] });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.querySelectorAll('[data-exec-toast], [data-exec-standalone-toast], [role="listbox"]').forEach((el) => el.remove());
});

const setup = () => {
  const fake = fakeStore();
  writeBrand(fake.store, { colors: { primary: '#d97757' }, font: 'Inter', voice: 'Warm.', logo: '' });
  fake.batches.length = 0;
  return fake;
};

async function open(store: BrandStore, extra: Record<string, unknown> = {}) {
  const onClose = vi.fn();
  const props = { tab, editor: store as unknown as Editor, onClose, canEdit: () => true, ...extra };
  await act(async () => root.render(<StyleDialog {...(props as Parameters<typeof StyleDialog>[0])} />));
  return onClose;
}

const hex = (label: string) => {
  const tag = [...document.querySelectorAll('label')].find((el) => el.textContent === label)!;
  return document.getElementById(tag.htmlFor) as HTMLInputElement;
};
const saveButton = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save')!;

async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test('shows an error toast and skips saving AGENTS.md when undo.runBatch throws', async () => {
  const fake = setup();
  fake.store.undo.runBatch = () => {
    throw new Error('Canvas editing is paused. Try again.');
  };
  const dispatched: string[] = [];
  const off = onToastDispatchedForTest((event) => {
    if (event.type === 'error') dispatched.push(event.body);
  });
  try {
    const onClose = await open(fake.store);
    await type(hex('Primary'), '#112233');
    await type(document.querySelector('textarea')!, 'Editorial');
    await act(async () => saveButton().click());
    const domToast = document.body.querySelector('[data-exec-toast]');
    expect(dispatched.length > 0 || domToast !== null).toBe(true);
    expect(save).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  } finally {
    off();
  }
});

test('accepts pasted bare hex, marks invalid hex while focused, keeps swatch focus rings, and avoids quiet-selector', async () => {
  const fake = setup();
  await open(fake.store);
  const accent = hex('Accent');
  expect(accent.getAttribute('maxlength')).toBeNull();
  const swatch = document.querySelector<HTMLInputElement>('input[aria-label="Accent color picker"]')!.closest('label')!;
  expect(swatch.className).toContain('has-[:focus-visible]:ring-2');
  expect(document.querySelector('[role="combobox"]')).not.toBeNull();
  expect(document.querySelector('.quiet-selector')).toBeNull();

  await act(async () => { accent.focus(); });
  await type(accent, 'zzzzzz');
  expect(accent.getAttribute('aria-invalid')).toBe('true');
  expect(accent.className).toContain('border-destructive');
  expect(accent.className).not.toContain('not-focus:border-destructive');
  expect(saveButton().disabled).toBe(true);

  await type(accent, '112233');
  expect(accent.getAttribute('aria-invalid')).toBeNull();
  expect(saveButton().disabled).toBe(false);
  await act(async () => { accent.blur(); });
  expect(accent.value).toBe('#112233');
});
