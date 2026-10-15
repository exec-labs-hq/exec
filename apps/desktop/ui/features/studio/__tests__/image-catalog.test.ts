import { expect, test } from 'vitest';
import { createProjectDoc } from '@exec-studio/sync';
import type { StudioImageCatalog, StudioImageModel } from '../../../platform/tauri/studio/image-models.js';
import { catalogSections, resolveImageChoice, searchModels } from '../composer/model/image-catalog.js';
import { paramsForModel, readImageSettings } from '../composer/model/image-settings.js';

const model = (patch: Partial<StudioImageModel> = {}): StudioImageModel => ({
  ref: 'v:a', name: 'Alpha One', maker: 'Maker A', featured: true, rank: 1, blurb: '', modes: ['create'], maxRefs: 0,
  params: { resolution: { type: 'enum', values: ['1K', '2K'], default: '2K' } },
  priceByResolution: { '1K': '0.134', '2K': '0.2' }, priceEstimate: 'exact', ...patch,
});
const catalog = (models: StudioImageModel[], defaultRef: string | null = 'v:a'): StudioImageCatalog => ({ updatedAt: 't', defaultRef, models });
const saved = (patch: Partial<ReturnType<typeof readImageSettings>> = {}) => ({ model: null, params: {}, ...patch });

test('the run choice beats the saved model, which beats the catalog default', () => {
  const all = catalog([model(), model({ ref: 'v:b' }), model({ ref: 'v:c' })]);
  expect(resolveImageChoice('v:c', saved({ model: 'v:b' }), all)).toEqual({ ref: 'v:c', source: 'run' });
  expect(resolveImageChoice(null, saved({ model: 'v:b' }), all)).toEqual({ ref: 'v:b', source: 'saved' });
  expect(resolveImageChoice(null, saved(), all)).toEqual({ ref: 'v:a', source: 'catalog_default' });
});

test('a ref absent from the loaded catalog is none, never another paid model', () => {
  const all = catalog([model()]);
  expect(resolveImageChoice('v:gone', saved({ model: 'v:a' }), all)).toEqual({ ref: null, source: 'none' });
  expect(resolveImageChoice(null, saved({ model: 'v:gone' }), all)).toEqual({ ref: null, source: 'none' });
  expect(resolveImageChoice(null, saved(), catalog([model()], null))).toEqual({ ref: null, source: 'none' });
});

test('an unavailable catalog passes the run or saved ref as unverified, else null', () => {
  expect(resolveImageChoice('v:r', saved({ model: 'v:s' }), null)).toEqual({ ref: 'v:r', source: 'unverified' });
  expect(resolveImageChoice(null, saved({ model: 'v:s' }), null)).toEqual({ ref: 'v:s', source: 'unverified' });
  expect(resolveImageChoice(null, saved(), null)).toEqual({ ref: null, source: 'none' });
});

test('sections list featured models by rank, then all models, filtered by name or maker', () => {
  const all = catalog([
    model({ ref: 'v:2', name: 'Two', rank: 2 }), model({ ref: 'v:1', name: 'One', rank: 1 }),
    model({ ref: 'v:3', name: 'Three', rank: 3, featured: false, maker: 'Zed' }),
  ]);
  expect(catalogSections(all, '').recommended.map((m) => m.ref)).toEqual(['v:1', 'v:2']);
  expect(catalogSections(all, '').all).toHaveLength(3);
  expect(searchModels(all.models, 'ZED').map((m) => m.ref)).toEqual(['v:3']);
  expect(catalogSections(all, 'zed').recommended).toEqual([]);
});

test('saved settings read the replica: a bounded string model and individually valid params', () => {
  const project = createProjectDoc({ id: 'p', title: 'T' });
  project.settings.set('models', { image: 'v:a' });
  project.settings.set('params', { image: { resolution: '2K', aspect_ratio: 7, quality: 'high', seed: 12, extra: 'x' } });
  expect(readImageSettings(project)).toEqual({ model: 'v:a', params: { resolution: '2K', quality: 'high', seed: 12 } });
  project.settings.set('models', { image: '' });
  project.settings.set('params', { image: 'nope' });
  expect(readImageSettings(project)).toEqual({ model: null, params: {} });
  project.settings.set('models', { image: 'x'.repeat(257) });
  expect(readImageSettings(project).model).toBeNull();
  project.doc.destroy();
});

test('params absent from the new model enum are dropped, never substituted', () => {
  const next = model({ params: { resolution: { type: 'enum', values: ['1K'], default: '1K' } } });
  expect(paramsForModel({ resolution: '2K', aspect_ratio: '1:1', seed: 3 }, next)).toEqual({ seed: 3 });
  expect(paramsForModel({ resolution: '1K' }, next)).toEqual({ resolution: '1K' });
});
