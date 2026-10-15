import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { StudioImageCatalog } from '../../../platform/tauri/studio/image-models.js';

const load = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/studio/image-models.js', () => ({ studioImageModels: load }));
import { useImageModelCatalog, type ImageCatalogState } from '../composer/runtime/useImageModelCatalog.js';

const make = (ref: string): StudioImageCatalog => ({ updatedAt: 't', defaultRef: ref, models: [] });
let root: Root; let host: HTMLDivElement; let seen: ImageCatalogState;
function Probe({ lifetime = 'L1', enabled = true }: { lifetime?: string; enabled?: boolean }) {
  seen = useImageModelCatalog(lifetime, enabled);
  return null;
}
const mount = (props: { lifetime?: string; enabled?: boolean } = {}) => act(async () => root.render(<Probe {...props} />));
const deferred = <T,>() => { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host); load.mockReset();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('loads once when enabled and not at all while disabled', async () => {
  load.mockResolvedValue(make('a'));
  await mount({ enabled: false });
  expect(load).not.toHaveBeenCalled();
  expect(seen.status).toBe('idle');
  await mount();
  await mount();
  expect(load).toHaveBeenCalledOnce();
  expect(seen.status).toBe('ready');
  expect(seen.catalog?.defaultRef).toBe('a');
});

test('a failure with nothing known is an error with no catalog, and Try again loads it', async () => {
  load.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(make('a'));
  await mount();
  expect(seen).toMatchObject({ status: 'error', catalog: null, stale: false });
  await act(async () => seen.retry());
  expect(seen).toMatchObject({ status: 'ready', stale: false });
});

test('a failed refresh keeps the last known catalog and marks it stale', async () => {
  load.mockResolvedValueOnce(make('a')).mockRejectedValueOnce(new Error('offline'));
  await mount();
  await act(async () => seen.retry());
  expect(seen).toMatchObject({ status: 'error', stale: true });
  expect(seen.catalog?.defaultRef).toBe('a');
});

test('a new owner lifetime drops the catalog and loads again', async () => {
  load.mockResolvedValueOnce(make('a')).mockResolvedValueOnce(make('b'));
  await mount();
  await mount({ lifetime: 'L2' });
  expect(load).toHaveBeenCalledTimes(2);
  expect(seen.catalog?.defaultRef).toBe('b');
});

test('a result that arrives for a retired lifetime is dropped', async () => {
  const slow = deferred<StudioImageCatalog>();
  load.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(make('b'));
  await mount();
  await mount({ lifetime: 'L2' });
  await act(async () => slow.resolve(make('old')));
  expect(seen.catalog?.defaultRef).toBe('b');
});
