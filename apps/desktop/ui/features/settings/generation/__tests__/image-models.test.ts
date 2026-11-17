import { expect, test } from 'vitest';
import { makerLogo } from '../../../../components/brand/ModelMakerIcon.js';
import type { StudioImageModel } from '../../../../platform/tauri/studio/image-models.js';
import {
  displayModelName, formatUsd, modelPrice, orderedModels, partitionModels, selectedRef,
} from '../model/image-models.js';

const model = (ref: string, extra: Partial<StudioImageModel> = {}): StudioImageModel => ({
  ref, name: ref, maker: 'Maker', featured: false, rank: 0, blurb: '', modes: [], maxRefs: 0,
  params: {}, priceByResolution: {}, priceEstimate: 'exact', ...extra,
});

test('strips redundant leading maker prefix case-insensitively and falls back to ref when blank', () => {
  expect(displayModelName(model('bfl:flux', { maker: 'Black Forest Labs', name: 'Black Forest Labs: FLUX.2 Pro' }))).toBe('FLUX.2 Pro');
  expect(displayModelName(model('g:nb', { maker: 'Google', name: 'google:   Nano Banana Pro  ' }))).toBe('Nano Banana Pro');
  expect(displayModelName(model('g:colon', { maker: 'Google', name: 'Google:   ' }))).toBe('Google:');
  expect(displayModelName(model('o:gpt', { maker: 'OpenAI', name: 'GPT Image 1.5' }))).toBe('GPT Image 1.5');
  expect(displayModelName(model('raw:ref', { maker: 'OpenAI', name: '   ' }))).toBe('raw:ref');
});

test('recommended models lead by rank, the rest follow alphabetically by display name', () => {
  const ordered = orderedModels([
    model('z', { name: 'Zeta' }),
    model('b', { name: 'Bravo', featured: true, rank: 2 }),
    model('a', { maker: 'Maker', name: 'Maker: Alpha' }),
    model('c', { name: 'Charlie', featured: true, rank: 1 }),
  ]);
  expect(ordered.map((item) => item.ref)).toEqual(['c', 'b', 'a', 'z']);
});

test('partitions recommended and more models and filters case-insensitively by name or maker', () => {
  const catalog = [
    model('r1', { name: 'Alpha', maker: 'OpenAI', featured: true, rank: 1 }),
    model('m2', { name: 'ByteDance: Seedream', maker: 'ByteDance', featured: false }),
    model('m1', { name: 'Aurora', maker: 'xAI', featured: false }),
  ];
  const all = partitionModels(catalog, '');
  expect(all.recommended.map((m) => m.ref)).toEqual(['r1']);
  expect(all.more.map((m) => m.ref)).toEqual(['m1', 'm2']);
  expect(all.filtered.map((m) => m.ref)).toEqual(['r1', 'm1', 'm2']);

  const byMaker = partitionModels(catalog, '  bytedance ');
  expect(byMaker.recommended).toEqual([]);
  expect(byMaker.more.map((m) => m.ref)).toEqual(['m2']);
  expect(byMaker.filtered.map((m) => m.ref)).toEqual(['m2']);
});

test('formats USD values crisply across integer, cent, sub-cent, and tiny ranges', () => {
  expect(formatUsd(0)).toBe('$0.00');
  expect(formatUsd(30)).toBe('$30');
  expect(formatUsd(12.5)).toBe('$12.50');
  expect(formatUsd(3.8)).toBe('$3.80');
  expect(formatUsd(0.1)).toBe('$0.10');
  expect(formatUsd(0.04)).toBe('$0.04');
  expect(formatUsd(0.075)).toBe('$0.075');
  expect(formatUsd(0.1344)).toBe('$0.134');
  expect(formatUsd(0.05268)).toBe('$0.053');
  expect(formatUsd(0.007)).toBe('$0.007');
  expect(formatUsd(0.0015)).toBe('$0.0015');
  expect(formatUsd(0.00003)).toBe('$0.00003');
  expect(formatUsd(0.0000005)).toBe('$0.0000005');
});

test('modelPrice prefers default resolution, then flat key, then cheapest resolution', () => {
  const withDefault = model('a', {
    params: { resolution: { type: 'enum', values: ['1K', '2K'], default: '2k' } },
    priceByResolution: { '1K': '0.1', '2K': '0.2' },
  });
  expect(modelPrice(withDefault)).toEqual({ label: '$0.20/img', description: '$0.20 per image (2K)' });

  const withFlat = model('b', { priceByResolution: { '': '0.04', '2K': '0.08' } });
  expect(modelPrice(withFlat)).toEqual({ label: '$0.04/img', description: '$0.04 per image' });

  const cheapest = model('c', { priceByResolution: { '4K': '0.4', '1K': '0.134', '2K': '0.2' } });
  expect(modelPrice(cheapest)).toEqual({ label: '$0.134/img', description: '$0.134 per image (1K)' });
});

test('modelPrice falls back to upstream rateUsd and rateUnit across megapixel, token, request, and image units', () => {
  expect(modelPrice(model('mp', {
    priceEstimate: 'unavailable', rateUsd: '0.03', rateUnit: 'megapixel',
  }))).toEqual({ label: '$0.03/MP', description: '$0.03 per megapixel' });

  expect(modelPrice(model('tok', {
    priceEstimate: 'unavailable', rateUsd: '0.00003', rateUnit: 'token',
  }))).toEqual({ label: '$30/1M tok', description: '$30 per 1M output tokens' });

  expect(modelPrice(model('tok2', {
    priceEstimate: 'unavailable', rateUsd: '0.0000038', rateUnit: 'token',
  }))).toEqual({ label: '$3.80/1M tok', description: '$3.80 per 1M output tokens' });

  expect(modelPrice(model('req', {
    priceEstimate: 'unavailable', rateUsd: '0.05', rateUnit: 'request',
  }))).toEqual({ label: '$0.05/req', description: '$0.05 per request' });

  expect(modelPrice(model('img', {
    priceEstimate: 'estimated', priceByResolution: {}, rateUsd: '0.007', rateUnit: 'image',
  }))).toEqual({ label: '$0.007/img', description: '$0.007 per image' });

  expect(modelPrice(model('none', { priceEstimate: 'unavailable' }))).toBeNull();
  expect(modelPrice(model('bad', { priceEstimate: 'unavailable', rateUsd: '-1', rateUnit: 'image' }))).toBeNull();
});

test('a stored default wins only while the catalog still lists it', () => {
  const models = [model('a'), model('b')];
  expect(selectedRef('b', models, 'a')).toBe('b');
  expect(selectedRef('gone', models, 'a')).toBe('a');
  expect(selectedRef(null, models, 'a')).toBe('a');
  expect(selectedRef(null, models, null)).toBeNull();
});

test('makerLogo resolves OpenRouter provider aliases to bundled maker marks', () => {
  expect(makerLogo('SpaceX AI')).not.toBeNull();
  expect(makerLogo('Ideogram AI')).not.toBeNull();
  expect(makerLogo('Google DeepMind')).not.toBeNull();
  expect(makerLogo('Google AI Studio')).not.toBeNull();
});
