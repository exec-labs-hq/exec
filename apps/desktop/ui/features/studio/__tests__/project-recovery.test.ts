// Private S7 behavioral fixture. Not executed or integrated during the freeze.
import { afterEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { at } from './support/at.js';
import { createEditor } from '@exec-studio/core/editor';
import { bindProjectGraph, createOrigin, createProjectGraph, projectDocFrom } from '@exec-studio/sync';
import { decode, encode } from '../runtime/project-bytes.js';
import { createNativeHostFixture } from './support/native-host-port.js';
import type { EventPayloadMap } from '../../../platform/tauri/event-contract.js';
import type { StudioHistoryState, StudioProjectOpenResult } from '../../../platform/tauri/studio/contracts.js';
import { applyAuthoritativeUpdate } from '../runtime/authoritative-update.js';
import { createProjectHistory } from '../runtime/project-history.js';
import { createProjectQueue } from '../runtime/project-queue.js';
import { subscribeProjectEvents } from '../runtime/project-subscriptions.js';

const listeners = vi.hoisted(() => [] as Array<{
  event: string; callback: (payload: unknown) => void; stop: ReturnType<typeof vi.fn>;
}>);
vi.mock('../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (event: string, callback: (payload: unknown) => void) => {
    const listener = { event, callback, stop: vi.fn() };
    listeners.push(listener);
    return listener.stop;
  }),
}));
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  listeners.length = 0;
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}

test('old listener and delayed push cannot overwrite revision-zero recovery or remove retained admitted bytes', async () => {
  const fixture = await createNativeHostFixture(); // real bundled Host child over JSON; restart() is a real new process
  const project = projectDocFrom(new Y.Doc());
  Y.applyUpdate(project.doc, await fixture.readUpdate()); // FULL exact host bytes
  const editor = createEditor({ graph: createProjectGraph(project), skipInitialGraphSetup: true });
  const origin = createOrigin({ actor: 'person:test', clientId: 'client-a', label: 'Edit' });
  const binding = bindProjectGraph(project, editor, () => origin);
  editor.subscribeToGraph();
  cleanups.push(() => { binding.destroy(); editor.dispose(); project.doc.destroy(); });
  const receiver = { project, editor, binding, settleInput: vi.fn() };
  let epoch = 0;
  let visibleHistory = await fixture.readHistory('client-a');
  const history = createProjectHistory(() => epoch, next => { visibleHistory = next; });
  history.seed(visibleHistory, epoch);
  const subscribe = (capturedEpoch: number) => subscribeProjectEvents({
    projectId: fixture.projectId, clientId: 'client-a', isCurrent: () => epoch === capturedEpoch,
    onSync: event => applyAuthoritativeUpdate(receiver, decode(event.update)),
    onHistory: event => history.accept(event.history, capturedEpoch),
    onConflict: vi.fn(), onSaved: vi.fn(), onSaveFailed: vi.fn(), onProjectState: vi.fn(), // host state is the session's separate subscribeHostState, no longer an epoch option
  });
  const oldSubscriptions = subscribe(epoch);
  cleanups.push(oldSubscriptions.retire);
  await oldSubscriptions.ready;
  const oldListeners = listeners.slice();
  const reply = deferred<StudioHistoryState>();
  const accepted = deferred<StudioHistoryState>();
  let first = true;
  const queue = createProjectQueue({
    isLive: () => true, getEpoch: () => epoch, onChange: vi.fn(), onFailure: vi.fn(),
    onHistory: next => history.accept(next, epoch),
    push: async entry => {
      const result = await fixture.call('sync.push', {
        clientId: 'client-a',
        update: encode(entry.update),
        origin: { actor: 'person:test', label: entry.label },
      }) as { history: StudioHistoryState };
      if (!first) return result.history;
      first = false;
      accepted.resolve(result.history);
      return reply.promise;
    },
  });
  cleanups.push(() => queue.dispose());
  const pageId = project.pages.get(0)!;
  const frontier = Y.encodeStateVector(project.doc);
  editor.graph.updateNode(pageId, { name: 'Queued edit' });
  binding.flush();
  const update = Y.encodeStateAsUpdate(project.doc, frontier);
  expect(queue.admit(update, 'Rename page')).toBe(true);
  const exactHead = queue.retained()[0];
  const oldDrain = queue.drain();
  const oldHistory = await accepted.promise;
  expect(oldHistory.canUndo).toBe(true);
  oldSubscriptions.retire();
  for (const listener of oldListeners) expect(listener.stop).toHaveBeenCalledOnce();
  epoch++;
  history.begin(epoch);
  expect(queue.pendingDrain).toBe(oldDrain);
  // The server accepted and saved this exact head, but its old UI reply is
  // still delayed. No new push starts while that finite owner is pending.
  await fixture.restart(); // graceful flush, proven exit, then a new child on the same directories
  const nextSubscriptions = subscribe(epoch);
  cleanups.push(nextSubscriptions.retire);
  await nextSubscriptions.ready;
  const opened: StudioProjectOpenResult = await fixture.open('client-a');
  expect(opened.history).toMatchObject({ revision: 0, canUndo: false, canRedo: false });
  applyAuthoritativeUpdate(receiver, decode(opened.update));
  history.seed(opened.history, epoch);
  expect(visibleHistory).toEqual(opened.history);
  receiver.settleInput.mockClear();
  const lateHistory: EventPayloadMap['studio://history'] = {
    projectId: fixture.projectId, clientId: 'client-a',
    history: { ...oldHistory, revision: 90 },
  };
  oldListeners.find(listener => listener.event === 'studio://history')!.callback(lateHistory);
  const empty = new Y.Doc();
  const emptyUpdate = Y.encodeStateAsUpdate(empty);
  empty.destroy();
  oldListeners.find(listener => listener.event === 'studio://sync')!.callback({
    projectId: fixture.projectId, clientId: 'client-remote', origin,
    update: encode(emptyUpdate),
  });
  expect(receiver.settleInput).not.toHaveBeenCalled();
  expect(visibleHistory).toEqual(opened.history);
  reply.resolve(oldHistory);
  await oldDrain;
  expect(visibleHistory).toEqual(opened.history);
  expect(queue.retained()[0]).toBe(exactHead);
  expect(at(queue.retained(), 0).update).toBe(update);
  await queue.drain();
  expect(queue.count).toBe(0);
  // Idempotent re-admission after restart does not invent persisted history.
  expect(visibleHistory).toEqual(opened.history);
  const nextFrontier = Y.encodeStateVector(project.doc);
  editor.graph.updateNode(pageId, { name: 'Next accepted edit' });
  binding.flush();
  queue.admit(Y.encodeStateAsUpdate(project.doc, nextFrontier), 'Next edit');
  await queue.drain();
  expect(visibleHistory.canUndo).toBe(true);
  await fixture.call('undo.person', { clientId: 'client-a' });
  applyAuthoritativeUpdate(receiver, await fixture.readUpdate(Y.encodeStateVector(project.doc))); // exact diff bytes
  expect(editor.graph.getNode(pageId)!.name).toBe('Queued edit');
});

test('a new captured history event arriving during open wins over its older response', () => {
  let epoch = 0;
  let visible: StudioHistoryState = { revision: 80, canUndo: true, canRedo: false, undoLabel: 'Old host', redoLabel: null };
  const history = createProjectHistory(() => epoch, next => { visible = next; });
  history.seed(visible, epoch);
  epoch++;
  history.begin(epoch);
  const first = { revision: 1, canUndo: true, canRedo: false, undoLabel: 'New edit', redoLabel: null };
  history.accept(first, epoch);
  expect(visible.revision).toBe(80);
  history.seed({ revision: 0, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null }, epoch);
  expect(visible).toBe(first);
  history.accept({ ...first, revision: 90 }, epoch - 1);
  expect(visible).toBe(first);
});
