import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Editor } from '@exec-studio/core/editor';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import * as api from '../../instructions/api/agent-instructions.js';
import { StyleDialog } from '../components/style/StyleDialog.js';
import { BRAND_IMPORT_PROMPT } from '../model/brand-import-prompt.js';
import { readBrand, writeBrand } from '../model/brand.js';
import { fakeStore } from './brand-store.js';

vi.mock('../../instructions/api/agent-instructions.js', () => ({ readAgentInstructions: vi.fn(), saveAgentInstructions: vi.fn() }));
const fonts = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/studio/fonts.js', () => ({ studioFontsList: fonts }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const read = vi.mocked(api.readAgentInstructions);
const save = vi.mocked(api.saveAgentInstructions);
const tab = { id: 'tab-1', title: 'Landing', slug: 'landing', threadId: 't1', projectId: 'p1' } as unknown as CanvasWorkspaceTab;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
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
async function open(fake: ReturnType<typeof fakeStore>, extra: Record<string, unknown> = {}) {
  const onClose = vi.fn();
  const props = { tab, editor: fake.store as unknown as Editor, onClose, canEdit: () => true, ...extra };
  await act(async () => root.render(<StyleDialog {...(props as Parameters<typeof StyleDialog>[0])} />));
  return onClose;
}
const hex = (label: string) => {
  const tag = [...document.querySelectorAll('label')].find((el) => el.textContent === label)!;
  return document.getElementById(tag.htmlFor) as HTMLInputElement;
};
const notes = () => document.querySelector('textarea')!;
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label)!;
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
}

test('shows the saved brand and notes, and Save stays off until something changes', async () => {
  await open(setup());
  expect(hex('Primary').value).toBe('#d97757');
  expect(notes().value).toBe('Calm.');
  expect(button('Save').disabled).toBe(true);
});

test('a color change alone saves as one undo step, leaves the notes file alone and keeps the voice', async () => {
  const fake = setup();
  const onClose = await open(fake);
  await type(hex('Accent'), '#6A9BCC');
  expect(button('Save').disabled).toBe(false);
  await act(async () => button('Save').click());
  expect(save).not.toHaveBeenCalled();
  expect(fake.batches).toEqual(['Update brand']);
  expect(readBrand(fake.store)).toMatchObject({ colors: { primary: '#d97757', accent: '#6a9bcc' }, voice: 'Warm.', font: 'Inter' });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('brand and notes save together, brand first so a paused canvas aborts before writing notes', async () => {
  const fake = setup();
  save.mockImplementation(async () => { expect(fake.batches).toEqual(['Update brand']); return { content: 'Calmer.', exists: true, sha256: 'sha-calmer' }; });
  const onClose = await open(fake);
  await type(notes(), 'Calmer.');
  await type(hex('Text'), '#141413');
  await act(async () => button('Save').click());
  expect(save).toHaveBeenCalledWith('t1', 'Calmer.', 'sha-calm', { surface: 'canvas', slug: 'landing' });
  expect(fake.batches).toEqual(['Update brand']);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('a notes save that fails after brand saves keeps the dialog open without re-applying brand on retry', async () => {
  const fake = setup();
  save.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'style_unavailable' }));
  const onClose = await open(fake);
  await type(notes(), 'Calmer.');
  await type(hex('Text'), '#141413');
  await act(async () => button('Save').click());
  expect(fake.batches).toEqual(['Update brand']);
  expect(onClose).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('Brand was saved');
  expect(document.body.textContent).toContain('Save this first');
  save.mockResolvedValueOnce({ content: 'Calmer.', exists: true, sha256: 'sha-calmer' });
  await act(async () => button('Save').click());
  expect(fake.batches).toEqual(['Update brand']);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('a color that is not hex turns Save off and is marked', async () => {
  await open(setup());
  await type(hex('Accent'), 'red');
  expect(button('Save').disabled).toBe(true);
  expect(hex('Accent').getAttribute('aria-invalid')).toBe('true');
  await type(hex('Accent'), '#abc');
  expect(button('Save').disabled).toBe(false);
});

test('the brand can still be saved when the notes file could not be read', async () => {
  read.mockRejectedValue(new Error('x'));
  const fake = setup();
  await open(fake);
  await type(hex('Accent'), '#111111');
  await act(async () => button('Save').click());
  expect(fake.batches).toEqual(['Update brand']);
});

test('advice appears for unreadable text and for a font that is not installed, and never blocks Save', async () => {
  fonts.mockResolvedValue({ families: [{ family: 'Lora' }] });
  await open(setup());
  await type(hex('Text'), '#777777');
  await type(hex('Background'), '#888888');
  const advice = document.querySelector('[aria-label="Brand advice"]')!.textContent!;
  expect(advice).toContain('hard to read');
  expect(advice).toContain('Inter is not installed');
  expect(button('Save').disabled).toBe(false);
});

test('Use selection takes an image layer as the logo, and a non-image selection is refused', async () => {
  const fake = setup();
  fake.nodes.set('n-text', 'Headline');
  fake.nodes.set('n-logo', 'Logo mark');
  fake.images.add('n-logo');
  fake.selected.add('n-text');
  await open(fake);
  expect(button('Use selection').disabled).toBe(true);
  await act(async () => root.unmount());
  root = createRoot(host);
  fake.selected.clear(); fake.selected.add('n-logo');
  await open(fake);
  expect(button('Use selection').disabled).toBe(false);
  await act(async () => button('Use selection').click());
  expect(document.body.textContent).toContain('Logo mark');
  await act(async () => button('Save').click());
  expect(readBrand(fake.store).logo).toBe('n-logo');
});

test('Fill from a site or image fills the prompt box and closes, and only a canvas offers it', async () => {
  const onCompose = vi.fn();
  const onClose = await open(setup(), { onCompose });
  await act(async () => button('Fill from a site or image').click());
  expect(onCompose).toHaveBeenCalledWith(BRAND_IMPORT_PROMPT);
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
  root = createRoot(host);
  await open(setup(), { onCompose, tab: { ...tab, surface: 'editor' } });
  expect(button('Fill from a site or image')).toBeUndefined();
});

test('hides the Logo row and Use selection on a video tab', async () => {
  await open(setup(), { tab: { ...tab, surface: 'editor' } });
  const dialog = document.querySelector('dialog')!;
  expect(dialog.textContent).not.toContain('Logo');
  expect(dialog.textContent).not.toContain('Use selection');
});

test('deduplicates existing brand font case-insensitively against installed fonts', async () => {
  fonts.mockResolvedValue({ families: [{ family: 'Inter' }] });
  const fake = fakeStore();
  writeBrand(fake.store, { colors: { primary: '#d97757' }, font: 'inter', voice: 'Warm.', logo: '' });
  fake.batches.length = 0;
  await open(fake);
  const trigger = document.querySelector<HTMLButtonElement>('button[role="combobox"]')!;
  await act(async () => trigger.click());
  const items = [...document.body.querySelectorAll('[role="option"]')].map((el) => el.textContent?.trim() ?? '');
  expect(items).toContain('Default font');
  expect(items.filter((label) => label.toLowerCase() === 'inter')).toHaveLength(1);
});
