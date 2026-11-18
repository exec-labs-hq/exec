// Actual CanvasView/provider/pane/surface hooks and bundled Host JSON. Only native
// commands, the CanvasKit initializer, presentation tokens and GPU/input factories are faked.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { createNativeHostFixture, type NativeHostFixture } from './support/native-host-port.js';
import { prepareProjects, type RestoreProjects } from './support/restore-projects.js';
import './support/warm-session-replica.js';

const native = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), push: vi.fn() }));
const kit = vi.hoisted(() => ({ initialize: vi.fn() }));
const gpu = vi.hoisted(() => ({ mount: vi.fn(), unmount: vi.fn(), create: vi.fn() }));
const input = vi.hoisted(() => ({ create: vi.fn(), attach: vi.fn(), detach: vi.fn() }));
vi.mock('@exec-studio/core/canvaskit', () => ({ getCanvasKit: kit.initialize }));
vi.mock('@exec-studio/input', async original => ({
  ...(await original<typeof import('@exec-studio/input')>()),
  createCanvasSurface: () => {
    gpu.create();
    return { mount: gpu.mount, unmount: gpu.unmount, requestRender: vi.fn() };
  },
  createCanvasInput: () => {
    input.create();
    return { attach: input.attach, detach: input.detach, settleInteractions: vi.fn(),
      onCursorChange: () => () => {}, onContextMenu: () => () => {} };
  },
}));
vi.mock('../runtime/presentation-theme.js', () => ({
  createPresentationTheme: () => ({ dispose: vi.fn(), getPresentationTheme: () => ({ floor: {}, rulers: {} }) }),
}));
vi.mock('../../../platform/tauri/studio/projects.js', () => ({
  studioProjectOpen: native.open, studioProjectClose: native.close, studioProjectEdit: vi.fn(),
  studioProjectCreate: vi.fn(), studioProjectList: vi.fn(), studioProjectResolveConflict: vi.fn(),
}));
vi.mock('../../../platform/tauri/studio/sync.js', () => ({
  studioSyncPush: native.push, studioUndo: vi.fn(), studioRedo: vi.fn(),
  studioViewportReport: vi.fn(async () => ({})), studioSelectionReport: vi.fn(async () => ({})),
}));
vi.mock('../../../platform/tauri/studio/fonts.js', () => ({ studioFontsList: vi.fn(), studioFontBytes: vi.fn() }));
vi.mock('../../../platform/tauri/events.js', () => ({ on: async () => () => {} }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
let CanvasView: typeof import('../components/CanvasView.js')['CanvasView'];
let Provider: typeof import('../components/StudioWorkspaceProvider.js')['StudioWorkspaceProvider'];
let fx: NativeHostFixture | null = null;
let projects: RestoreProjects;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let opening = deferred<void>();
let preparing = deferred<object>();
const quiet = () => act(async () => {
  for (let turn = 0; turn < 12; turn++) await new Promise(resolve => setTimeout(resolve, 0));
});
const until = (assertion: () => void) => act(async () => {
  await vi.waitFor(assertion, { timeout: 4000 });
});
const renderView = (tab: CanvasWorkspaceTab) => <CanvasView key={tab.id}
  tab={tab} bottomInset={0} onActivate={vi.fn()} onClose={vi.fn()} isFocused={() => true} />;
async function mount(keys = ['a']) {
  const tabs = keys.map(key => projects.tab(key, 'thread-a'));
  await act(async () => root!.render(<Provider tabs={tabs} accountKey="account"
    lifetimeKey="L1" onTabChange={vi.fn()}>{tabs.map(renderView)}</Provider>));
  await until(() => expect(native.open).toHaveBeenCalledTimes(keys.length));
}
const retryButton = () => [...container!.querySelectorAll('button')].find(button => button.textContent === 'Try again');

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  fx = null; root = null; container = null;
  vi.resetModules();
  vi.clearAllMocks();
  opening = deferred<void>();
  preparing = deferred<object>();
  kit.initialize.mockImplementation(() => preparing.promise);
  ({ CanvasView } = await import('../components/CanvasView.js'));
  ({ StudioWorkspaceProvider: Provider } = await import('../components/StudioWorkspaceProvider.js'));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  fx = await createNativeHostFixture();
  projects = await prepareProjects(fx, ['a', 'b']);
  native.open.mockImplementation(async args => { await opening.promise; return projects.open(args); });
  native.close.mockImplementation(args => projects.close(args));
  native.push.mockImplementation(args => projects.push(args));
});
afterEach(async () => {
  const failures: unknown[] = [];
  try { if (root) await act(async () => root!.unmount()); } catch (error) { failures.push(error); }
  opening.resolve();
  preparing.resolve({});
  container?.remove();
  try { if (fx) await fx.dispose(); } catch (error) { failures.push(error); }
  if (failures.length) throw new AggregateError(failures, 'CanvasKit preparation teardown failed');
});

test('CanvasKit starts in the actual pane while native open is held, without editor or surface', async () => {
  await mount();
  expect(kit.initialize).toHaveBeenCalledOnce();
  expect(container!.querySelector('canvas')).toBeNull();
  expect(gpu.create).not.toHaveBeenCalled();
  expect(input.create).not.toHaveBeenCalled();
  await act(async () => preparing.resolve({}));
  await quiet();
  expect(gpu.mount).not.toHaveBeenCalled();
  await act(async () => opening.resolve());
  await until(() => expect(gpu.mount).toHaveBeenCalledOnce());
  expect(input.attach).toHaveBeenCalledOnce();
  expect(kit.initialize).toHaveBeenCalledOnce();
});

test('an editor becoming current before CanvasKit still waits for the captured preparation', async () => {
  await mount();
  await act(async () => opening.resolve());
  await until(() => expect(input.create).toHaveBeenCalledOnce());
  expect(gpu.mount).not.toHaveBeenCalled();
  expect(input.attach).not.toHaveBeenCalled();
  await act(async () => preparing.resolve({}));
  await until(() => expect(gpu.mount).toHaveBeenCalledOnce());
  expect(kit.initialize).toHaveBeenCalledOnce();
});

test('an early rejected preparation reaches existing failure UI once and only explicit retry loads again', async () => {
  await mount();
  expect(kit.initialize).toHaveBeenCalledOnce();
  await act(async () => preparing.reject(new Error('fixture CanvasKit failure')));
  await quiet();
  expect(gpu.create).not.toHaveBeenCalled();
  preparing = deferred<object>();
  await act(async () => opening.resolve());
  // The failure UI arrives through a lazy chunk. Each attempt flushes React inside its own act, so
  // the wait follows the render instead of assuming it lands within a fixed number of turns.
  await vi.waitFor(async () => {
    await quiet();
    expect(retryButton()).toBeDefined();
  }, { timeout: 4000 });
  expect(gpu.mount).not.toHaveBeenCalled();
  expect(kit.initialize).toHaveBeenCalledOnce();
  await act(async () => retryButton()?.click());
  await until(() => expect(kit.initialize).toHaveBeenCalledTimes(2));
  await act(async () => preparing.resolve({}));
  await until(() => expect(gpu.mount).toHaveBeenCalledOnce());
  expect(input.attach).toHaveBeenCalledOnce();
});

test('a retired pane cannot publish late GPU or input effects', async () => {
  await mount();
  await act(async () => opening.resolve());
  await until(() => expect(input.create).toHaveBeenCalledOnce());
  await act(async () => root!.unmount());
  root = null;
  await act(async () => preparing.resolve({}));
  await quiet();
  expect(gpu.mount).not.toHaveBeenCalled();
  expect(input.attach).not.toHaveBeenCalled();
  expect(input.detach).toHaveBeenCalledOnce();
});

test('concurrent actual panes share the existing initializer and exact CanvasKit instance', async () => {
  await mount(['a', 'b']);
  expect(kit.initialize).toHaveBeenCalledOnce();
  expect(gpu.create).not.toHaveBeenCalled();
  const instance = {};
  await act(async () => { opening.resolve(); preparing.resolve(instance); });
  await until(() => expect(gpu.mount).toHaveBeenCalledTimes(2));
  expect(gpu.mount.mock.calls.map(call => call[1].ck)).toEqual([instance, instance]);
  expect(kit.initialize).toHaveBeenCalledOnce();
});
