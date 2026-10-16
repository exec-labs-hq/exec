import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { StudioImageCatalog, StudioImageModel } from '../../../../platform/tauri/studio/image-models.js';
import { GenerationSettingsPage } from '../GenerationSettingsPage.js';

const mocks = vi.hoisted(() => ({ models: vi.fn(), current: vi.fn(), save: vi.fn() }));
vi.mock('../../../../platform/tauri/studio/image-models.js', () => ({ studioImageModels: mocks.models }));
vi.mock('../../../../platform/tauri/studio/image-default.js', () => ({
  studioImageDefault: mocks.current, studioImageDefaultSet: mocks.save,
}));

const model = (ref: string, name: string, extra: Partial<StudioImageModel> = {}): StudioImageModel => ({
  ref, name, maker: 'Maker', featured: false, rank: 0, blurb: `${name} blurb`, modes: ['create'], maxRefs: 0,
  params: {}, priceByResolution: { '1K': '0.134' }, priceEstimate: 'exact', ...extra,
});
const catalog: StudioImageCatalog = {
  updatedAt: 't', defaultRef: 'm:alpha',
  models: [model('m:beta', 'Beta'), model('m:alpha', 'Alpha', { featured: true, rank: 1 })],
};

let host: HTMLDivElement;
let root: Root;
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const button = (label: string) => [...host.querySelectorAll('button')].find((item) => item.textContent === label);

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.models.mockResolvedValue(catalog);
  mocks.current.mockResolvedValue(null);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

async function open() {
  await act(async () => root.render(<GenerationSettingsPage />));
  await settle();
}

// New settings tab: nothing earlier to be RED against.
test('lists the catalog with recommended models first and marks the catalog default when none is chosen', async () => {
  await open();
  expect(host.querySelector('#generation-heading')?.textContent).toBe('Generation');
  const titles = [...host.querySelectorAll('p.font-medium')].map((item) => item.textContent);
  expect(titles).toEqual(['Alpha', 'Beta']);
  expect(host.textContent).toContain('From $0.134 per image');
  expect(host.textContent).toContain('Default');
  expect(button('Use recommended')).toBeUndefined();
});

test('choosing a model saves it and shows it as the default only after native confirms', async () => {
  mocks.save.mockResolvedValue('m:beta');
  await open();
  await act(async () => { button('Use as default')!.click(); });
  await settle();
  expect(mocks.save).toHaveBeenCalledWith('m:beta');
  expect(button('Use recommended')).toBeDefined();
});

test('a refused save leaves the previous default and says so', async () => {
  mocks.save.mockRejectedValue(new Error('refused'));
  await open();
  await act(async () => { button('Use as default')!.click(); });
  await settle();
  expect(host.textContent).toContain("Couldn't save");
  expect(button('Use recommended')).toBeUndefined();
});

test('a stored default the catalog no longer lists falls back to the catalog default', async () => {
  mocks.current.mockResolvedValue('m:gone');
  await open();
  const alpha = [...host.querySelectorAll('p.font-medium')].find((item) => item.textContent === 'Alpha')!.closest('div.px-3\\.5');
  expect(alpha?.textContent).toContain('Default');
  expect(button('Use as default')).toBeDefined();
  expect(button('Use recommended')).toBeDefined();
});

test('use recommended clears the device default', async () => {
  mocks.current.mockResolvedValue('m:beta');
  mocks.save.mockResolvedValue(null);
  await open();
  await act(async () => { button('Use recommended')!.click(); });
  await settle();
  expect(mocks.save).toHaveBeenCalledWith(null);
  expect(button('Use recommended')).toBeUndefined();
});

test('an unavailable catalog offers a retry that loads again', async () => {
  mocks.models.mockRejectedValueOnce(new Error('offline'));
  await open();
  expect(host.textContent).toContain('Models are unavailable');
  await act(async () => { button('Try again')!.click(); });
  await settle();
  expect(host.textContent).toContain('Beta');
});
