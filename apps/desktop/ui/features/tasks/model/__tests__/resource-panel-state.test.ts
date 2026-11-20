import { describe, expect, test } from 'vitest';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import { MAX_RESOURCE_TABS, initialPanelState, resourceKey, resourcePanelReducer as reduce } from '../resource-panel-state.js';
import type { PanelClaim, PanelResourceRef, ResourcePanelState } from '../resource-panel-types.js';
import { isDirtyTab } from '../resource-panel-dirty.js';
import { parsePanelState, savePanelState, serializePanelState } from '../resource-panel-storage.js';

const ref = (id: string, workerId: string | null = null): PanelResourceRef => ({ workerId, resourceId: id, kind: 'document' });
const claimOf = (generation: number): PanelClaim => ({ workerId: 'w1', generation, reportRevision: 1 });
const open = (state: ResourcePanelState, id: string, protectedKeys: string[] = [], workerId: string | null = null, claim: PanelClaim | null = null) =>
  reduce(state, { type: 'open', ref: ref(id, workerId), title: id, claim, isProtected: (key) => protectedKeys.includes(key) });
const dirty = { id: 'x', kind: 'edit', dirty: true } as unknown as WorkspaceTab;

describe('resource panel state', () => {
  test('open dedupes on owner and native id, never on title', () => {
    let s = open(initialPanelState, 'a');
    s = open(s, 'b');
    s = open(s, 'a');
    expect(s.entries.map((e) => e.resourceId)).toEqual(['a', 'b']);
    expect(s.activeKey).toBe(resourceKey(ref('a')));
    s = open(s, 'a', [], 'w1');
    expect(s.entries).toHaveLength(2);
  });

  test('the same native id from worker A, worker B or the Task inventory selects one tab', () => {
    let s = open(initialPanelState, 'f', [], 'workerA', claimOf(1));
    s = open(open(s, 'other'), 'f', [], 'workerB', claimOf(2));
    s = open(s, 'f', [], null);
    expect(s.entries.filter((e) => e.resourceId === 'f')).toHaveLength(1);
    expect(s.activeKey).toBe(resourceKey(ref('f')));
    expect(s.entries[0]!.claim).toEqual(claimOf(1));
  });

  test('a live tab keeps its first claim; an unavailable one takes the explicit new claim', () => {
    const key = resourceKey(ref('f'));
    let s = reduce(open(initialPanelState, 'f', [], 'w1', claimOf(1)), { type: 'resolved', key, status: 'ready', tab: null });
    expect(open(s, 'f', [], 'w1', claimOf(2)).entries[0]!.claim).toEqual(claimOf(1));
    s = reduce(s, { type: 'resolved', key, status: 'unavailable', tab: null });
    const reopened = open(s, 'f', [], 'w1', claimOf(2)).entries[0]!;
    expect(reopened).toMatchObject({ status: 'checking', claim: claimOf(2) });
  });

  test('Canvas and Artifact drafts count as unsaved work', () => {
    expect(isDirtyTab({ kind: 'canvas', draft: true } as never)).toBe(true);
    expect(isDirtyTab({ kind: 'artifact', draft: true } as never)).toBe(true);
    expect(isDirtyTab({ kind: 'artifact', draft: false } as never)).toBe(false);
  });

  test('metadata updates are quiet: no reveal, selection or order change', () => {
    let s = open(initialPanelState, 'a');
    s = reduce(open(s, 'b'), { type: 'hide' });
    const next = reduce(s, { type: 'metadata', key: resourceKey(ref('a')), title: 'Renamed' });
    expect(next.open).toBe(false);
    expect(next.activeKey).toBe(s.activeKey);
    expect(next.entries.map((e) => e.resourceId)).toEqual(['a', 'b']);
    expect(next.entries[0]!.title).toBe('Renamed');
  });

  test('an older Bot result cannot restore the previous title of an open Canvas', () => {
    const canvasRef = { ...ref('a'), kind: 'canvas' as const };
    const key = resourceKey(canvasRef);
    const state = reduce(initialPanelState, { type: 'open', ref: canvasRef, title: 'Old', claim: null, isProtected: () => false });
    const canvas: WorkspaceTab = { id: 'canvas', kind: 'canvas', title: 'New', projectId: 'a', slug: 'a', threadId: 't', pageId: null };
    const ready = reduce(state, { type: 'resolved', key, status: 'ready', tab: canvas, title: canvas.title });
    expect(reduce(ready, { type: 'metadata', key, title: 'Old' })).toBe(ready);
  });

  test('at 30 tabs the oldest clean inactive tab is evicted and dirty tabs are protected', () => {
    let s = initialPanelState;
    for (let i = 0; i < MAX_RESOURCE_TABS; i += 1) s = open(s, `r${i}`);
    const first = resourceKey(ref('r0'));
    const evicting = open(s, 'new', [first]);
    expect(evicting.entries).toHaveLength(MAX_RESOURCE_TABS);
    expect(evicting.entries.some((e) => e.resourceId === 'r0')).toBe(true);
    expect(evicting.entries.some((e) => e.resourceId === 'r1')).toBe(false);
    const allDirty = s.entries.map((e) => e.key);
    const refused = open(s, 'new', allDirty);
    expect(refused.entries).toHaveLength(MAX_RESOURCE_TABS);
    expect(refused.notice).toBe('limit');
    expect(refused.entries.some((e) => e.resourceId === 'new')).toBe(false);
  });

  test('closing the last resource returns to the inventory without hiding the panel', () => {
    const s = reduce(open(initialPanelState, 'a'), { type: 'close', key: resourceKey(ref('a')) });
    expect(s).toMatchObject({ open: true, activeKey: null, entries: [] });
  });

  test('patchTab only touches the owning entry and syncs its title when the tab is renamed', () => {
    let s = open(open(initialPanelState, 'a'), 'b');
    s = reduce(s, { type: 'resolved', key: resourceKey(ref('a')), status: 'ready', tab: dirty });
    s = reduce(s, { type: 'patchTab', key: resourceKey(ref('b')), patch: (t) => t });
    expect(s.entries[1]!.tab).toBeNull();
    s = reduce(s, { type: 'patchTab', key: resourceKey(ref('a')), patch: (t) => ({ ...t, title: 'Published title' }) });
    expect(s.entries[0]!.title).toBe('Published title');
  });
});

describe('resource panel persistence', () => {
  test('does not restore person-created Browser tabs without a saved receipt', () => {
    const session = { ...ref('browser:current'), kind: 'browser' as const };
    const saved = { ...ref('browser:saved'), kind: 'browser' as const };
    const existing = reduce(initialPanelState, {
      type: 'open', ref: saved, title: 'Saved page', claim: null, isProtected: () => false,
    });
    const state = reduce(existing, {
      type: 'open', ref: session, title: 'New tab', claim: null, sessionOnly: true, isProtected: () => false,
    });
    const raw = serializePanelState(state);
    expect(raw).not.toContain('browser:current');
    expect(parsePanelState(raw)).toMatchObject({ open: true, activeKey: null, entries: [{ resourceId: saved.resourceId }] });
  });

  test('round trip keeps references only and restores unverified', () => {
    let s = open(open(initialPanelState, 'a'), 'b', [], 'w1');
    s = reduce(reduce(s, { type: 'resolved', key: resourceKey(ref('a')), status: 'ready', tab: dirty }), { type: 'width', width: 480 });
    const raw = serializePanelState(s);
    expect(raw).not.toContain('dirty');
    expect(serializePanelState(open(s, 'c', [], 'w9', claimOf(4)))).not.toContain('generation');
    const back = parsePanelState(raw)!;
    expect(back.open).toBe(true);
    expect(back.preferredWidth).toBe(480);
    expect(back.entries.map((e) => [e.workerId, e.resourceId, e.status, e.claim, e.tab])).toEqual([[null, 'a', 'checking', null, null], ['w1', 'b', 'checking', null, null]]);
  });

  test('rejects wrong versions, junk kinds and bounds the list', () => {
    expect(parsePanelState('{"v":9,"entries":[]}')).toBeNull();
    expect(parsePanelState('nope')).toBeNull();
    const entries = Array.from({ length: 80 }, (_, i) => ({ workerId: null, resourceId: `r${i}`, kind: 'document', title: 't' }));
    entries.push({ workerId: null, resourceId: 'bad', kind: 'terminal' as never, title: 't' });
    expect(parsePanelState(JSON.stringify({ v: 1, open: true, entries }))!.entries).toHaveLength(MAX_RESOURCE_TABS);
  });

  test('a storage failure reports false and throws nothing', () => {
    const storage = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
    expect(savePanelState(storage, 'u', 'c', initialPanelState)).toBe(false);
  });
});
