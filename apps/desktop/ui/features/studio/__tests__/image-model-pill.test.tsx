import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi, type Mock } from 'vitest';
import type { StudioImageCatalog, StudioImageModel } from '../../../platform/tauri/studio/image-models.js';
import { CanvasGenerateModelPill } from '../composer/components/CanvasGenerateModelPill.js';
import type { MediaComposerState } from '../composer/runtime/useMediaModelChoice.js';
import type { ImageModelState } from '../composer/runtime/useImageModelChoice.js';

const model = (ref: string, patch: Partial<StudioImageModel> = {}): StudioImageModel => ({
  ref, name: `Name ${ref}`, maker: `Maker ${ref}`, featured: true, rank: 1, blurb: '', modes: ['create'], maxRefs: 0,
  params: { resolution: { type: 'enum', values: ['1K', '2K'], default: '2K' } },
  priceByResolution: { '1K': '0.134', '2K': '0.2' }, priceEstimate: 'exact', ...patch,
});
const catalog: StudioImageCatalog = {
  updatedAt: 't', defaultRef: 'a',
  models: [model('a', { rank: 1 }), model('b', { rank: 2 }), model('c', { featured: false, rank: 3, priceByResolution: {}, priceEstimate: 'estimated' })],
};
let root: Root; let host: HTMLDivElement; let open: boolean; let onOpenChange: Mock<(open: boolean) => void>;
let state: ImageModelState; let compact = false;
const base = (patch: Partial<ImageModelState> = {}): ImageModelState => ({
  choice: { ref: 'a', source: 'catalog_default' },
  catalog: { status: 'ready', catalog, stale: false, retry: vi.fn() },
  saved: { model: null, params: {} },
  choose: vi.fn(), persist: vi.fn(async () => true), ...patch,
});
const render = () => act(async () => root.render(<CanvasGenerateModelPill context={{ open, onOpenChange, compact }} state={state} />));
const $ = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
const press = (key: string, target: Element = $('[role="dialog"]')) =>
  act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
const search = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($('input'), value);
  $('input').dispatchEvent(new Event('input', { bubbles: true }));
});
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  open = false; compact = false; onOpenChange = vi.fn(); state = base();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('the closed pill shows the chosen catalog name with the haspopup contract', async () => {
  await render();
  const button = $('button');
  expect(button.getAttribute('aria-label')).toBe('Generate model: Name a');
  expect(button.getAttribute('aria-haspopup')).toBe('dialog');
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => button.click());
  expect(onOpenChange).toHaveBeenCalledWith(true);
});

test('the open menu lists Recommended in sentence case, with only the maker mark and name per row', async () => {
  open = true; await render();
  expect(host.textContent).toContain('Recommended');
  expect(host.textContent).toContain('All models (3)');
  expect(host.querySelector('.type-hint')).toBeNull();
  const options = [...host.querySelectorAll('[role="option"]')];
  expect(options.map((o) => o.textContent)).toEqual(['Name a', 'Name b']);
  expect(options[0]!.getAttribute('aria-selected')).toBe('true');
  await act(async () => $('button[aria-expanded="false"]').click());
  const all = [...host.querySelectorAll('[role="option"]')].map((o) => o.textContent);
  expect(all[all.length - 1]).toBe('Name c');
});

test('a known maker shows its logo and an unknown maker a neutral glyph, never an initial or a price', async () => {
  state = base({ catalog: { status: 'ready', stale: false, retry: vi.fn(), catalog: { ...catalog, models: [model('a', { maker: 'OpenAI' }), model('b', { maker: 'Unlisted Lab' })] } } });
  open = true; await render();
  const [known, unknown] = [...host.querySelectorAll('[role="option"]')];
  expect(known!.querySelector('span[style*="mask"]')).not.toBeNull();
  expect(unknown!.querySelector('span[style*="mask"]')).toBeNull();
  expect(unknown!.querySelector('svg')).not.toBeNull();
  expect(host.textContent).not.toMatch(/\$/);
});

test('typing filters by name or maker, and arrows plus Enter pick the active row', async () => {
  open = true; await render();
  expect($('input').getAttribute('role')).toBe('combobox');
  await search('maker b');
  expect([...host.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(['Name b']);
  await search('');
  await press('ArrowDown');
  expect($('input').getAttribute('aria-activedescendant')).toBe('image-model-option-1');
  await press('Enter');
  expect(state.choose).toHaveBeenCalledExactlyOnceWith('b');
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test('Escape closes the menu and returns focus to the pill', async () => {
  open = true; await render();
  const button = $('button[aria-haspopup="dialog"]');
  await press('Escape');
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(document.activeElement).toBe(button);
});

test('Home and End jump to the first and last visible model rows', async () => {
  open = true; await render();
  await press('End');
  expect($('input').getAttribute('aria-activedescendant')).toBe('image-model-option-1');
  await press('Home');
  expect($('input').getAttribute('aria-activedescendant')).toBe('image-model-option-0');
});

test('loading shows the skeleton and an offline catalog shows the failure with Try again', async () => {
  state = base({ catalog: { status: 'loading', catalog: null, stale: false, retry: vi.fn() }, choice: { ref: null, source: 'none' } });
  open = true; await render();
  expect(host.querySelector('[role="option"]')).toBeNull();
  expect($('button').getAttribute('aria-label')).toBe('Generate model: Loading models');
  const retry = vi.fn();
  state = base({ catalog: { status: 'error', catalog: null, stale: false, retry }, choice: { ref: null, source: 'none' } });
  await render();
  expect(document.body.textContent).toContain("Couldn't load models");
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!.click());
  expect(retry).toHaveBeenCalledOnce();
});

test('a stale last-known catalog still lists models', async () => {
  state = base({ catalog: { status: 'error', catalog, stale: true, retry: vi.fn() } });
  open = true; await render();
  expect(host.querySelectorAll('[role="option"]').length).toBe(2);
});

test('the default checkbox saves the model with params its enums still allow, and reports a failed save', async () => {
  state = base({ saved: { model: 'z', params: { resolution: '1K', aspect_ratio: '1:1' } } });
  open = true; await render();
  const box = () => $('[role="checkbox"]');
  expect(box().getAttribute('aria-checked')).toBe('false');
  await act(async () => box().click());
  expect(state.persist).toHaveBeenCalledExactlyOnceWith('a', { resolution: '1K' });
  vi.mocked(state.persist).mockResolvedValueOnce(false);
  await act(async () => box().click());
  expect(document.body.textContent).toContain("Couldn't save the default. Try again.");
  expect(box().getAttribute('aria-checked')).toBe('false');
});

test('the checkbox reads the saved model, not an optimistic flag', async () => {
  state = base({ saved: { model: 'a', params: {} } });
  open = true; await render();
  expect($('[role="checkbox"]').getAttribute('aria-checked')).toBe('true');
});

test('composer sources hold no raw color, shadow, price, model or maker literal', () => {
  const dir = join(import.meta.dirname, '..', 'composer');
  const files = ['components', 'model', 'runtime'].flatMap((sub) => readdirSync(join(dir, sub)).map((f) => join(dir, sub, f)));
  const offenders = files.flatMap((file) => {
    const text = readFileSync(file, 'utf8');
    return [/#[0-9a-fA-F]{3,8}\b/, /rgba?\(/, /\$\d/, /Nano Banana|Seedream|FLUX|GPT Image|Google|OpenAI|ByteDance/, /shadow-\[/, /rounded-\[/]
      .filter((pattern) => pattern.test(text)).map((pattern) => `${file}: ${pattern}`);
  });
  expect(offenders).toEqual([]);
});

test('a compact pill is an icon whose tooltip names the model, with the same accessible name', async () => {
  compact = true; await render();
  const button = $('button');
  expect(button.textContent).toBe('');
  expect(button.getAttribute('aria-label')).toBe('Generate model: Name a');
  expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Generate model: Name a');
  await act(async () => button.click());
  expect(onOpenChange).toHaveBeenCalledWith(true);
});

test('a full pill adds no tooltip', async () => {
  await render();
  expect($('button').getAttribute('aria-describedby')).toBeNull();
});

test('a design Canvas shows image options without exposing or loading audio generation', async () => {
  const enableAudioCatalogs = vi.fn();
  const setImageChip = vi.fn();
  const mediaState = {
    imageChips: {},
    setImageChip,
    enableAudioCatalogs,
  } as unknown as MediaComposerState;
  const renderPill = (isOpen: boolean) => act(async () => root.render(
    <CanvasGenerateModelPill
      context={{ open: isOpen, onOpenChange, compact: false }}
      state={state}
      mediaState={mediaState}
      audioEnabled={false}
    />,
  ));

  await renderPill(false);
  await act(async () => $('button[aria-haspopup="dialog"]').click());
  expect(enableAudioCatalogs).not.toHaveBeenCalled();
  await renderPill(true);
  expect(host.querySelector('[aria-label="Media type"]')).toBeNull();
  expect(host.textContent).toContain('Name a');
  expect(host.querySelector('[aria-label*="Resolution" i]')).not.toBeNull();
});
