import { expect, test } from 'vitest';
import type { StudioImageModel } from '../../../../platform/tauri/studio/image-models.js';
import { fromPrice, orderedModels, selectedRef } from '../model/image-models.js';

const model = (ref: string, extra: Partial<StudioImageModel> = {}): StudioImageModel => ({
  ref, name: ref, maker: 'M', featured: false, rank: 0, blurb: '', modes: [], maxRefs: 0,
  params: {}, priceByResolution: {}, priceEstimate: 'exact', ...extra,
});

test('recommended models lead by rank, the rest follow by name', () => {
  const ordered = orderedModels([model('z'), model('b', { featured: true, rank: 2 }), model('a'), model('c', { featured: true, rank: 1 })]);
  expect(ordered.map((item) => item.ref)).toEqual(['c', 'b', 'a', 'z']);
});

test('the price is the cheapest the server sent, verbatim, and absent when it cannot price', () => {
  expect(fromPrice(model('a', { priceByResolution: { '4K': '0.4', '1K': '0.134', '2K': '0.2' } }))).toBe('From $0.134 per image');
  expect(fromPrice(model('a', { priceByResolution: {} }))).toBeNull();
  expect(fromPrice(model('a', { priceByResolution: { '1K': '0.1' }, priceEstimate: 'unavailable' }))).toBeNull();
});

test('a stored default wins only while the catalog still lists it', () => {
  const models = [model('a'), model('b')];
  expect(selectedRef('b', models, 'a')).toBe('b');
  expect(selectedRef('gone', models, 'a')).toBe('a');
  expect(selectedRef(null, models, 'a')).toBe('a');
  expect(selectedRef(null, models, null)).toBeNull();
});
