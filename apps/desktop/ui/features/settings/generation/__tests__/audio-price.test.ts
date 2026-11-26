import { expect, test } from 'vitest';
import type { StudioMediaModel } from '../../../../platform/tauri/studio/media-models.js';
import { modelPrice } from '../model/image-models.js';

const audio = (change: Partial<StudioMediaModel>): StudioMediaModel => ({
  ref: 'openrouter:x/y', name: 'Y', maker: 'X', featured: false, rank: 0, blurb: '', modes: [], maxRefs: 0,
  params: {}, priceByResolution: {}, priceEstimate: 'exact', ...change,
});

// Each audio model is priced in the unit its provider bills, never as an image.
test('music is priced per song or clip', () => {
  expect(modelPrice(audio({ rateUsd: '0.08', rateUnit: 'song' }))).toEqual({ label: '$0.08/song', description: '$0.08 per song' });
  expect(modelPrice(audio({ rateUsd: '0.04', rateUnit: 'clip' }))).toEqual({ label: '$0.04/clip', description: '$0.04 per clip' });
});

test('voice is priced per 1,000 characters, and says when that is an upper bound', () => {
  expect(modelPrice(audio({ rateUsd: '0.0000275', rateUnit: 'character', priceEstimate: 'estimated' }))).toEqual({
    label: '$0.028/1K chars', description: 'Up to $0.0275 per 1,000 characters',
  });
  expect(modelPrice(audio({ rateUsd: '0.00003', rateUnit: 'character' }))?.description).toBe('$0.03 per 1,000 characters');
});

test('captions are priced per minute of audio', () => {
  expect(modelPrice(audio({ rateUsd: '0.0001', rateUnit: 'second' }))).toEqual({
    label: '$0.006/min', description: '$0.006 per minute of audio',
  });
});

test('an audio model without a rate has no price badge', () => {
  expect(modelPrice(audio({ priceEstimate: 'unavailable', rateUnit: 'song' }))).toBeNull();
});
