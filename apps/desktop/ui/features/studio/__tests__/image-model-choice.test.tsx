import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { StudioImageCatalog } from '../../../platform/tauri/studio/image-models.js';

const load = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/studio/image-models.js', () => ({ studioImageModels: load }));
import { StudioWorkspaceContext, type StudioWorkspaceOwner } from '../runtime/workspace-context.js';
import { RUN_CHOICE_TABS, useImageModelChoice, type ImageModelState } from '../composer/runtime/useImageModelChoice.js';
import { createFixture, type Fixture } from './support/inspector-fixture.js';

const tab = (id: string): CanvasWorkspaceTab => ({ id, kind: 'canvas', threadId: 'th', projectId: `p-${id}`, slug: id, title: id, pageId: null });
const model = (ref: string) => ({
  ref, name: ref, maker: 'M', featured: true, rank: 1, blurb: '', modes: ['create'], maxRefs: 0,
  params: { resolution: { type: 'enum' as const, values: ['1K'], default: '1K' } }, priceByResolution: { '1K': '0.1' }, priceEstimate: 'exact' as const,
});
const catalog: StudioImageCatalog = { updatedAt: 't', defaultRef: 'v:a', models: ['v:a', 'v:b'].map(model) };
let fixture: Fixture; let lifetime: string; let seen: ImageModelState; let edit: ReturnType<typeof vi.fn>;

function Probe({ current }: { current: CanvasWorkspaceTab | null }) { seen = useImageModelChoice(current); return null; }
const mount = async (current: CanvasWorkspaceTab | null) => {
  const session = { subscribe: () => () => {}, getSnapshot: () => fixture.view, edit };
  const owner = {
    lookup: () => session, subscribe: () => () => {}, getSnapshot: () => ({ lifetimeKey: lifetime }),
  } as unknown as StudioWorkspaceOwner;
  await act(async () => fixture.root.render(<StudioWorkspaceContext.Provider value={owner}><Probe current={current} /></StudioWorkspaceContext.Provider>));
};
beforeEach(() => { fixture = createFixture(); lifetime = 'L1'; load.mockReset().mockResolvedValue(catalog); edit = vi.fn(async () => true); });
afterEach(async () => fixture.dispose());

test('with nothing saved or chosen the catalog default is the choice', async () => {
  fixture.project.settings.set('models', { image: '' });
  await mount(tab('a'));
  expect(seen.choice).toEqual({ ref: 'v:a', source: 'catalog_default' });
});

test('the saved project model beats the default, and a run choice beats both for that tab only', async () => {
  fixture.project.settings.set('models', { image: 'v:b' });
  await mount(tab('a'));
  expect(seen.choice).toEqual({ ref: 'v:b', source: 'saved' });
  await act(async () => seen.choose('v:a'));
  expect(seen.choice).toEqual({ ref: 'v:a', source: 'run' });
  await mount(tab('other'));
  expect(seen.choice.source).toBe('saved');
  await mount(tab('a'));
  expect(seen.choice).toEqual({ ref: 'v:a', source: 'run' });
});

test('run choices are dropped when the owner lifetime changes and bounded to twelve tabs', async () => {
  await mount(tab('a'));
  await act(async () => seen.choose('v:b'));
  lifetime = 'L2';
  await mount(tab('a'));
  expect(seen.choice.source).not.toBe('run');
  expect(RUN_CHOICE_TABS).toBe(12);
});

test('an offline catalog passes the saved ref through unverified and a missing one gives none', async () => {
  load.mockRejectedValue(new Error('offline'));
  fixture.project.settings.set('models', { image: 'v:s' });
  await mount(tab('a'));
  expect(seen.choice).toEqual({ ref: 'v:s', source: 'unverified' });
  fixture.project.settings.set('models', { image: '' });
  await mount(tab('b'));
  expect(seen.choice).toEqual({ ref: null, source: 'none' });
});

test('persist sends the complete model and params pair through the existing image_settings edit', async () => {
  await mount(tab('a'));
  let ok = false;
  await act(async () => { ok = await seen.persist('v:b', { resolution: '1K' }); });
  expect(ok).toBe(true);
  expect(edit).toHaveBeenCalledExactlyOnceWith({ kind: 'image_settings', model: 'v:b', params: { resolution: '1K' } });
  edit.mockResolvedValueOnce(false);
  await act(async () => { ok = await seen.persist('v:b', {}); });
  expect(ok).toBe(false);
  edit.mockRejectedValueOnce(new Error('boom'));
  await act(async () => { ok = await seen.persist('v:b', {}); });
  expect(ok).toBe(false);
});

test('no tab means no catalog request and an empty choice', async () => {
  await mount(null);
  expect(load).not.toHaveBeenCalled();
  expect(seen.choice).toEqual({ ref: null, source: 'none' });
});
