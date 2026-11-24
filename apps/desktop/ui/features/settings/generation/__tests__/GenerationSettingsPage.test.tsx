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
  ref, name, maker: 'OpenAI', featured: false, rank: 0, blurb: `${name} marketing description`, modes: ['create'], maxRefs: 0,
  params: {}, priceByResolution: { '1K': '0.134' }, priceEstimate: 'exact', ...extra,
});
const catalog: StudioImageCatalog = {
  updatedAt: 't', defaultRef: 'm:alpha',
  models: [
    model('m:beta', 'OpenAI: Beta', { priceByResolution: {}, priceEstimate: 'unavailable', rateUsd: '0.03', rateUnit: 'megapixel' }),
    model('m:alpha', 'Alpha', { featured: true, rank: 1 }),
  ],
};

let host: HTMLDivElement;
let root: Root;
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const button = (label: string) => [...document.body.querySelectorAll('button')].find((item) => item.textContent === label);
const rowFor = (title: string) => [...host.querySelectorAll('p.font-medium')]
  .find((item) => item.textContent === title)?.closest('div.px-3\\.5') ?? null;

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

test('shows only icon and clean model name on the left and renders SemanticToken pricing right before default control', async () => {
  mocks.models.mockResolvedValueOnce({
    ...catalog,
    models: [
      ...catalog.models,
      model('m:gamma', 'Gamma', { priceByResolution: {}, priceEstimate: 'unavailable', rateUsd: '0.00003', rateUnit: 'token' }),
    ],
  });
  await open();
  expect(host.querySelector('#generation-heading')?.textContent).toBe('Generation');
  expect(host.querySelector('#generation-recommended-heading')?.textContent).toBe('Recommended');
  expect(host.querySelector('#generation-more-heading')?.textContent).toBe('More models');

  const titles = [...host.querySelectorAll('p.font-medium')].map((item) => item.textContent);
  expect(titles).toEqual(['Alpha', 'Beta', 'Gamma']);
  expect(host.textContent).not.toContain('marketing description');
  expect(host.textContent).not.toContain('From $');

  const alphaRow = rowFor('Alpha')!;
  const alphaRight = alphaRow.lastElementChild!;
  const alphaToken = alphaRight.firstElementChild?.querySelector('.astryx-token');
  expect(alphaToken?.textContent).toBe('$0.134/img');
  expect(alphaToken?.getAttribute('aria-description')).toBe('$0.134 per image (1K)');
  expect(alphaRight.lastElementChild?.textContent).toBe('Default');

  const betaRight = rowFor('Beta')!.lastElementChild!;
  expect(betaRight.firstElementChild?.querySelector('.astryx-token')?.textContent).toBe('$0.03/MP');
  expect(betaRight.lastElementChild?.textContent).toBe('Use as default');

  const gammaRight = rowFor('Gamma')!.lastElementChild!;
  expect(gammaRight.firstElementChild?.querySelector('.astryx-token')?.textContent).toBe('$30/1M tok');
  expect(button('Use recommended')).toBeUndefined();
});

test('choosing a model shows row-scoped Saving state and updates Default only after native confirms', async () => {
  let resolveSave!: (value: string | null) => void;
  mocks.save.mockImplementation(() => new Promise<string | null>((resolve) => { resolveSave = resolve; }));
  await open();

  await act(async () => { button('Use as default')!.click(); });
  expect(rowFor('Beta')?.textContent).toContain('Saving');
  expect(rowFor('Alpha')?.textContent).toContain('Default');

  await act(async () => { resolveSave('m:beta'); });
  await settle();
  expect(mocks.save).toHaveBeenCalledWith('m:beta');
  expect(rowFor('Beta')?.textContent).toContain('Default');
  expect(button('Use recommended')).toBeUndefined();
});

test('a refused save leaves the previous default and announces failure', async () => {
  mocks.save.mockRejectedValue(new Error('denied'));
  await open();
  await act(async () => { button('Use as default')!.click(); });
  await settle();
  expect(document.body.textContent).toContain("Couldn't save");
  expect(rowFor('Alpha')?.textContent).toContain('Default');
});

test('a stored default the catalog no longer lists falls back to the catalog default', async () => {
  mocks.current.mockResolvedValue('m:gone');
  await open();
  expect(rowFor('Alpha')?.textContent).toContain('Default');
  expect(button('Use as default')).toBeDefined();
  expect(button('Use recommended')).toBeUndefined();
});

test('switching back from a custom default uses the row button with no header reset button', async () => {
  mocks.current.mockResolvedValue('m:beta');
  mocks.save.mockResolvedValue('m:alpha');
  await open();
  expect(button('Use recommended')).toBeUndefined();
  expect(rowFor('Beta')?.textContent).toContain('Default');
  await act(async () => { rowFor('Alpha')!.querySelector('button')!.click(); });
  await settle();
  expect(mocks.save).toHaveBeenCalledWith('m:alpha');
  expect(rowFor('Alpha')?.textContent).toContain('Default');
});

test('an unavailable catalog offers a retry that loads again', async () => {
  mocks.models.mockRejectedValueOnce(new Error('offline'));
  await open();
  expect(document.body.textContent).toContain('Models are unavailable');
  expect(host.textContent).toContain('Models unavailable');
  await act(async () => { button('Try again')!.click(); });
  await settle();
  expect(host.textContent).toContain('Beta');
});

test('shows a search filter when more than 4 models exist and renders empty search feedback', async () => {
  mocks.models.mockResolvedValueOnce({
    updatedAt: 't', defaultRef: 'm:1',
    models: [
      model('m:1', 'Alpha', { featured: true, rank: 1 }),
      model('m:2', 'Beta', { maker: 'Google' }),
      model('m:3', 'Gamma', { maker: 'xAI' }),
      model('m:4', 'Delta', { maker: 'Ideogram' }),
      model('m:5', 'Epsilon', { maker: 'Black Forest Labs' }),
    ],
  });
  await open();
  const input = host.querySelector<HTMLInputElement>('#generation-model-filter')!;
  expect(input).not.toBeNull();

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'ideogram');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect([...host.querySelectorAll('p.font-medium')].map((el) => el.textContent)).toEqual(['Delta']);

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'nonexistent');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.textContent).toContain('No models match "nonexistent".');
});

test('auto-revalidates stale unpriced cached catalogs and supports explicit Refresh', async () => {
  const stale = {
    updatedAt: 't1', defaultRef: 'm:alpha',
    models: [
      model('m:alpha', 'Alpha', { featured: true, rank: 1 }),
      model('m:stale', 'Stale', { priceByResolution: {}, priceEstimate: 'unavailable' }),
    ],
  };
  const healed = {
    updatedAt: 't2', defaultRef: 'm:alpha',
    models: [
      model('m:alpha', 'Alpha', { featured: true, rank: 1 }),
      model('m:stale', 'Stale', { priceByResolution: { '': '0.039' }, priceEstimate: 'estimated' }),
    ],
  };
  mocks.models.mockResolvedValueOnce(stale).mockResolvedValueOnce(healed);
  await open();
  await settle();
  expect(mocks.models).toHaveBeenCalledWith({ refresh: true });
  expect(rowFor('Stale')?.textContent).toContain('$0.039/img');

  mocks.models.mockResolvedValueOnce(healed);
  await act(async () => { button('Refresh')!.click(); });
  await settle();
  expect(mocks.models).toHaveBeenCalledTimes(3);
});
