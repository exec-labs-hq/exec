import { afterEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn(), emit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ emit: native.emit }));

const original = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
afterEach(() => {
  vi.resetModules();
  native.invoke.mockReset();
  if (original) Object.defineProperty(window, '__TAURI_INTERNALS__', original);
  else Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});

/** The Go `media.Catalog` JSON exactly as `studio_image_models` returns it (snake_case). */
const wire = () => ({
  updated_at: '2026-10-11T08:00:00Z',
  default: 'vendor:alpha',
  models: [
    {
      ref: 'vendor:alpha', name: 'Alpha One', maker: 'Maker A', featured: true, rank: 1, blurb: 'Fast',
      modes: ['create', 'edit'], max_refs: 4,
      params: {
        resolution: { type: 'enum', values: ['1K', '2K'], default: '2K' },
        aspect_ratio: { type: 'enum', values: ['1:1', '16:9'], default: '1:1' },
        seed: { type: 'range', min: 0, max: 100 },
      },
      price: { unit: 'image', by_resolution: { '1K': '0.134', '2K': '0.2' }, estimate: 'exact' },
    },
    {
      ref: 'vendor:beta', name: 'Beta', maker: 'Maker B', featured: false, rank: 9, blurb: '',
      modes: ['create'], max_refs: 0, params: {},
      price: { unit: 'image', by_resolution: {}, estimate: 'estimated' },
    },
  ],
});

test('parses the Go snake_case wire once into the UI model and leaves the wire untouched', async () => {
  const { parseImageCatalog } = await import('../image-models.js');
  const input = wire();
  const frozen = JSON.stringify(input);
  const catalog = parseImageCatalog(input);
  expect(JSON.stringify(input)).toBe(frozen);
  expect(catalog).toEqual({
    updatedAt: '2026-10-11T08:00:00Z',
    defaultRef: 'vendor:alpha',
    models: [
      {
        ref: 'vendor:alpha', name: 'Alpha One', maker: 'Maker A', featured: true, rank: 1, blurb: 'Fast',
        modes: ['create', 'edit'], maxRefs: 4,
        params: {
          resolution: { type: 'enum', values: ['1K', '2K'], default: '2K' },
          aspect_ratio: { type: 'enum', values: ['1:1', '16:9'], default: '1:1' },
          seed: { type: 'range', values: [], default: null },
        },
        priceByResolution: { '1K': '0.134', '2K': '0.2' }, priceEstimate: 'exact',
      },
      {
        ref: 'vendor:beta', name: 'Beta', maker: 'Maker B', featured: false, rank: 9, blurb: '',
        modes: ['create'], maxRefs: 0, params: {}, priceByResolution: {}, priceEstimate: 'estimated',
      },
    ],
  });
});

test('an empty default means no default ref', async () => {
  const { parseImageCatalog } = await import('../image-models.js');
  expect(parseImageCatalog({ ...wire(), default: '' }).defaultRef).toBeNull();
});

test.each([
  ['not an object', null],
  ['models missing', { updated_at: 'x', default: '' }],
  ['a model without a ref', { ...wire(), models: [{ ...wire().models[0], ref: '' }] }],
  ['a price that is not a decimal string', { ...wire(), models: [{ ...wire().models[0], price: { unit: 'image', by_resolution: { '1K': 0.1 }, estimate: 'exact' } }] }],
  ['a non-string rate_usd', { ...wire(), models: [{ ...wire().models[0], price: { unit: 'image', by_resolution: {}, estimate: 'unavailable', rate_usd: 0.03 } }] }],
  ['a non-string rate_unit', { ...wire(), models: [{ ...wire().models[0], price: { unit: 'image', by_resolution: {}, estimate: 'unavailable', rate_usd: '0.03', rate_unit: 42 } }] }],
  ['an unknown estimate', { ...wire(), models: [{ ...wire().models[0], price: { unit: 'image', by_resolution: {}, estimate: 'maybe' } }] }],
  ['a parameter of an unknown type', { ...wire(), models: [{ ...wire().models[0], params: { resolution: { type: 'blob' } } }] }],
  ['a missing price', { ...wire(), models: [{ ...wire().models[0], price: null }] }],
])('a malformed catalog is refused whole: %s', async (_name, input) => {
  const { parseImageCatalog } = await import('../image-models.js');
  expect(() => parseImageCatalog(input)).toThrow('Couldn\'t load image models');
});

test('studioImageModels calls the one finite command with no arguments and returns the parsed UI model', async () => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
  native.invoke.mockResolvedValueOnce(wire());
  const { studioImageModels } = await import('../image-models.js');
  const catalog = await studioImageModels();
  expect(native.invoke.mock.calls.map(([command, args]) => [command, args])).toEqual([['studio_image_models', {}]]);
  expect(catalog.models.map((model) => model.name)).toEqual(['Alpha One', 'Beta']);

  native.invoke.mockResolvedValueOnce(wire());
  await studioImageModels({ refresh: true });
  expect(native.invoke.mock.calls.at(-1)?.slice(0, 2)).toEqual(['studio_image_models', { refresh: true }]);
});

test('the browser preview refuses with the existing unavailable copy and calls nothing', async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  const { studioImageModels } = await import('../image-models.js');
  await expect(studioImageModels()).rejects.toThrow('Canvases are unavailable in the browser preview.');
  expect(native.invoke).not.toHaveBeenCalled();
});

test('a model the server cannot price is listed with no price instead of refusing the catalog', async () => {
  const { parseImageCatalog } = await import('../image-models.js');
  const input = wire();
  input.models[1]!.price = { unit: 'image', by_resolution: {}, estimate: 'unavailable' } as never;
  const model = parseImageCatalog(input).models[1]!;
  expect(model.priceEstimate).toBe('unavailable');
  expect(model.priceByResolution).toEqual({});
  const wrong = wire();
  wrong.models[1]!.price = { unit: 'image', by_resolution: {}, estimate: 'free' } as never;
  expect(() => parseImageCatalog(wrong)).toThrow("Couldn't load image models");
});

test('parses optional upstream rate_usd and rate_unit including when per-image estimate is unavailable', async () => {
  const { parseImageCatalog } = await import('../image-models.js');
  const input = wire();
  input.models[0]!.price = {
    unit: 'image', by_resolution: {}, estimate: 'unavailable', rate_usd: '0.03', rate_unit: 'megapixel',
  } as never;
  input.models[1]!.price = {
    unit: 'image', by_resolution: {}, estimate: 'unavailable', rate_usd: '', rate_unit: '',
  } as never;
  const parsed = parseImageCatalog(input).models;
  expect(parsed[0]!.rateUsd).toBe('0.03');
  expect(parsed[0]!.rateUnit).toBe('megapixel');
  expect('rateUsd' in parsed[1]!).toBe(false);
  expect('rateUnit' in parsed[1]!).toBe(false);
});
