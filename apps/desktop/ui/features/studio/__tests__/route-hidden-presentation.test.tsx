// Actual CanvasView, WorkspaceScreen, provider/session/replica and copied input,
// surface manager/render loop. Native ports use the real bundled Host fixture.
import { act, useContext } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { createOrigin } from '@exec-studio/sync';
import type { EventPayloadMap } from '../../../platform/tauri/event-contract.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { createNativeHostFixture, type NativeHostFixture } from './support/native-host-port.js';
import { prepareProjects, type RestoreProjects } from './support/restore-projects.js';
import { renderSeed } from './support/native-render-seed.js';
import { gpu, installVmCloneBoundary, installComputedTokens, installFrameQueue, currentEditor } from './support/route-hidden-gpu.js';
import './support/warm-session-replica.js';

const native = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), push: vi.fn(), undo: vi.fn(), redo: vi.fn() }));
const events = vi.hoisted(() => new Map<string, Set<(event: unknown) => void>>());
vi.mock('../../../platform/tauri/studio/projects.js', () => ({
  studioProjectOpen: native.open, studioProjectClose: native.close, studioProjectEdit: vi.fn(),
  studioProjectCreate: vi.fn(), studioProjectList: vi.fn(), studioProjectResolveConflict: vi.fn(),
}));
vi.mock('../../../platform/tauri/studio/sync.js', () => ({
  studioSyncPush: native.push, studioUndo: native.undo, studioRedo: native.redo,
  studioViewportReport: vi.fn(async () => ({})), studioSelectionReport: vi.fn(async () => ({})),
}));
vi.mock('../../../platform/tauri/studio/fonts.js', () => ({ studioFontsList: vi.fn(), studioFontBytes: vi.fn() }));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: async (name: string, callback: (event: unknown) => void) => {
    let listeners = events.get(name);
    if (!listeners) events.set(name, listeners = new Set());
    listeners.add(callback);
    return () => listeners.delete(callback);
  },
}));

let CanvasView: typeof import('../components/CanvasView.js')['CanvasView'];
let Provider: typeof import('../components/StudioWorkspaceProvider.js')['StudioWorkspaceProvider'];
let Screen: typeof import('../../workspace/screens/WorkspaceScreen.js')['WorkspaceScreen'];
let Context: typeof import('../runtime/workspace-context.js')['StudioWorkspaceContext'];
let owner: import('../runtime/workspace-context.js').StudioWorkspaceOwner | null;
let fx: NativeHostFixture | null;
let projects: RestoreProjects;
let tab: CanvasWorkspaceTab;
let root: Root | null;
let container: HTMLDivElement | null;
let frames: ReturnType<typeof installFrameQueue>;
let resolveKit: (kit: object) => void;

function CaptureOwner() {
  owner = useContext(Context);
  return null;
}
const quiet = () => act(async () => {
  for (let turn = 0; turn < 6; turn++) await new Promise(resolve => setTimeout(resolve, 0));
});
const until = (assertion: () => void) => act(async () => { await vi.waitFor(assertion, { timeout: 4000 }); });
async function render(visible: boolean) {
  await act(async () => root!.render(<Provider tabs={[tab]} accountKey="account"
    lifetimeKey="current" onTabChange={vi.fn()}>
    <CaptureOwner />
    <Screen isLive={visible} activeThreadId={tab.threadId} activeTaskConversationId={null}
      hasActiveThread activeWorkspaceTabId={tab.id} split={null}
      renderTaskChat={() => null} renderEmptyWorkspace={() => null} renderErrorBoundary={(_keys, content) => content}
      renderActiveWorkspaceTab={() => <CanvasView key={tab.id} tab={tab} bottomInset={0}
        isVisible={visible} isFocused={() => true} onActivate={vi.fn()} onClose={vi.fn()} />} />
  </Provider>));
}
function session() {
  const current = owner?.lookup(tab);
  if (!current) throw new Error('FIXTURE ERROR (not RED): session was not admitted');
  return current;
}
async function publishHostUpdate() {
  const update = Buffer.from(await fx!.readUpdate(Y.encodeStateVector(session().getSnapshot().project!.doc))).toString('base64');
  const payload: EventPayloadMap['studio://sync'] = {
    projectId: tab.projectId, clientId: 'remote', update,
    origin: createOrigin({ actor: 'agent:mcp:remote', label: 'Remote fixture' }),
  };
  await act(async () => { for (const callback of events.get('studio://sync') ?? []) callback(payload); });
}
async function ready() {
  await render(true);
  await act(async () => resolveKit({}));
  await until(() => expect(gpu.created).toBe(1));
  await quiet();
  await act(async () => frames.frame());
}

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetModules(); vi.clearAllMocks(); events.clear();
  owner = null; fx = null; root = null; container = null;
  gpu.created = 0; gpu.destroyed = 0; gpu.draws.length = 0;
  gpu.preparation = new Promise<object>(resolve => { resolveKit = resolve; });
  installVmCloneBoundary(); installComputedTokens(); frames = installFrameQueue();
  const paint = { fills: [{ color: { r: 1, g: 0, b: 0 } }] };
  const copied = structuredClone(paint);
  expect(copied).toEqual(paint);
  expect(copied.fills).not.toBe(paint.fills);
  const originalFill = paint.fills[0], copiedFill = copied.fills[0];
  if (!originalFill || !copiedFill) throw new Error('FIXTURE ERROR: expected one cloned paint');
  expect(copiedFill.color).not.toBe(originalFill.color);
  const cycle: { self?: object } = {}; cycle.self = cycle;
  const copiedCycle = structuredClone(cycle);
  expect(copiedCycle.self).toBe(copiedCycle);
  expect(Array.from(structuredClone(new Uint8Array([1, 2])))).toEqual([1, 2]);
  expect(() => structuredClone(() => {})).toThrow();
  ({ CanvasView } = await import('../components/CanvasView.js'));
  ({ StudioWorkspaceProvider: Provider } = await import('../components/StudioWorkspaceProvider.js'));
  ({ WorkspaceScreen: Screen } = await import('../../workspace/screens/WorkspaceScreen.js'));
  ({ StudioWorkspaceContext: Context } = await import('../runtime/workspace-context.js'));
  fx = await createNativeHostFixture(); projects = await prepareProjects(fx, ['a']); tab = projects.tab('a', 'thread');
  native.open.mockImplementation(args => projects.open(args));
  native.close.mockImplementation(args => projects.close(args));
  native.push.mockImplementation(args => projects.push(args));
  for (const kind of ['undo', 'redo'] as const) native[kind].mockImplementation(args => fx!.dispatch(`${kind}.person`, {
    projectId: args.project_id, clientId: args.client_id, stateVector: args.state_vector,
  }));
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  const errors: unknown[] = [];
  try { if (root) await act(async () => root!.unmount()); } catch (error) { errors.push(error); }
  resolveKit({}); container?.remove();
  try { if (fx) await fx.dispose(); } catch (error) { errors.push(error); }
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  if (errors.length) throw new AggregateError(errors, 'Route-hidden presentation cleanup failed');
});

test('hiding retires the actual surface and queued frame while the exact session and history survive', async () => {
  const seed = await renderSeed(fx!);
  await ready();
  const retained = session();
  const editor = currentEditor(retained);
  await act(async () => {
    editor.updateNodeWithUndo(seed.id, { name: 'Owned edit' }, 'Rename fixture');
    await retained.settle();
  });
  await until(() => expect(retained.getSnapshot().history.canUndo).toBe(true));
  const canonicalNode = JSON.stringify(retained.getSnapshot().project!.nodes.get(seed.id)!.toJSON());
  const authority = await fx!.readReplica();
  try { expect(authority.graph.getNode(seed.id)?.name).toBe('Owned edit'); }
  finally { authority.destroy(); }
  const history = retained.getSnapshot().history;
  const canvas = container!.querySelector('canvas')!;
  const previousPan = { x: editor.state.panX, y: editor.state.panY };
  editor.pan(12, 7);
  expect(frames.pending()).toBeGreaterThan(0);
  const draws = gpu.draws.length;
  await render(false);
  expect(container!.querySelector('canvas')).toBeNull();
  expect(gpu.destroyed).toBe(1);
  expect(editor.canvasRenderers).toHaveLength(0);
  expect(frames.pending()).toBe(0);
  await act(async () => frames.frame());
  expect(gpu.draws).toHaveLength(draws);
  expect(session()).toBe(retained);
  expect(retained.getSnapshot().history).toBe(history);
  expect(native.open).toHaveBeenCalledOnce();
  expect(native.close).not.toHaveBeenCalled();
  canvas.dispatchEvent(new WheelEvent('wheel', { deltaX: 70, deltaY: 60, bubbles: true }));
  expect(editor.state.panX).toBe(previousPan.x + 12);
  expect(editor.state.panY).toBe(previousPan.y + 7);
  await render(true);
  await until(() => expect(gpu.created).toBe(2));
  expect(session()).toBe(retained);
  expect(currentEditor(session())).toBe(editor);
  expect(JSON.stringify(retained.getSnapshot().project!.nodes.get(seed.id)!.toJSON())).toBe(canonicalNode);
  expect(retained.getSnapshot().history.undoLabel).toBe('Rename fixture');
  expect(native.open).toHaveBeenCalledOnce();
  expect(editor.canvasRenderers).toHaveLength(1);
  await act(async () => { editor.undo.undo(); });
  await until(() => expect(editor.graph.getNode(seed.id)?.name).toBe('Seed'));
  expect(retained.getSnapshot().history.canRedo).toBe(true);
  await act(async () => { editor.undo.redo(); });
  await until(() => expect(editor.graph.getNode(seed.id)?.name).toBe('Owned edit'));
  expect(native.undo).toHaveBeenCalledOnce();
  expect(native.redo).toHaveBeenCalledOnce();
  expect(retained.getSnapshot().history.canUndo).toBe(true);
});

test('late CanvasKit readiness stays fenced while hidden and mounts only the same current session on return', async () => {
  await render(true);
  await until(() => expect(session().getSnapshot().state).toBe('ready'));
  const retained = session();
  await render(false);
  await act(async () => resolveKit({}));
  await quiet();
  expect(gpu.created).toBe(0);
  expect(container!.querySelector('canvas')).toBeNull();
  expect(frames.pending()).toBe(0);
  expect(session()).toBe(retained);
  await render(true);
  await until(() => expect(gpu.created).toBe(1));
  expect(native.open).toHaveBeenCalledOnce();
});

test('hidden remote graph and generation updates remain authoritative without scheduling invisible draws', async () => {
  const seed = await renderSeed(fx!);
  await ready();
  const retained = session();
  await fx!.call('generation.begin', { generationId: 'gen_visible', actor: 'person:test', clientId: 'client-a',
    request: { prompt: 'Owned fixture', target: seed.id } });
  await publishHostUpdate();
  await act(async () => frames.frame());
  expect(frames.pending()).toBeGreaterThan(0); // Actual needsFrame sweep schedules the next frame.
  await render(false);
  expect(frames.pending()).toBe(0);
  const draws = gpu.draws.length;
  await fx!.tool('update_node', { id: seed.id, x: 77 }, 'agent:mcp:remote');
  await fx!.call('generation.fail', { generationId: 'gen_visible', code: 'fixture', message: 'Owned fixture refusal' });
  await publishHostUpdate();
  expect(currentEditor(retained).graph.getNode(seed.id)?.x).toBe(77);
  expect(retained.getSnapshot().project!.generations.get('gen_visible')?.get('state')).toBe('failed');
  expect(frames.pending()).toBe(0);
  await act(async () => frames.frame());
  expect(gpu.draws).toHaveLength(draws);
  await render(true);
  await until(() => expect(gpu.created).toBe(2));
  expect(gpu.draws.at(-1)?.graph).toBe(currentEditor(retained).graph);
  expect(gpu.draws.at(-1)?.graph.getNode(seed.id)?.x).toBe(77);
  expect(session()).toBe(retained);
  expect(native.open).toHaveBeenCalledOnce();
});

test('direct hidden CanvasView ignores edit keys and read-only shortcuts before editable admission', async () => {
  await ready();
  await render(false);
  const editor = currentEditor(session());
  const tool = editor.state.activeTool;
  const snapshot = container!.textContent;
  const edit = new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true });
  const panel = new KeyboardEvent('keydown', { code: 'Digit1', altKey: true, bubbles: true, cancelable: true });
  await act(async () => { window.dispatchEvent(edit); window.dispatchEvent(panel); });
  expect(editor.state.activeTool).toBe(tool);
  expect(edit.defaultPrevented).toBe(false);
  expect(panel.defaultPrevented).toBe(false);
  expect(container!.textContent).toBe(snapshot);
  expect(native.push).not.toHaveBeenCalled();
});
