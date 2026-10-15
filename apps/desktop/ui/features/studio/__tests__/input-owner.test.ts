import { afterEach, expect, test, vi } from 'vitest';
import { createCanvasInput } from '@exec-studio/input';
import { createDomHarness } from '../../../../../../packages/studio/packages/input/tests/dom-harness';
import { createProjectInputOwner } from '../runtime/project-input-owner.js';

let harness: ReturnType<typeof createDomHarness> | null = null;
afterEach(() => { harness?.dispose(); harness = null; });

test('native retirement cancels the mounted provisional input and never invokes completed-edit settlement', () => {
  harness = createDomHarness();
  const { editor, input, dispatch, target } = harness;
  let live = true;
  const owner = createProjectInputOwner(() => live);
  const settle = vi.spyOn(input, 'settleInteractions');
  const release = vi.fn(() => input.detach());
  owner.registerInput(input, release, () => ({ width: 1200, height: 800 }));
  const original = editor.graph.createNode('RECTANGLE', editor.state.currentPageId);
  editor.updateNodeWithUndo(original.id, { name: 'Renamed' }, 'Rename');
  editor.undoAction();
  editor.setTool('RECTANGLE');
  dispatch('pointerdown', 300, 300);
  dispatch('mousedown', 300, 300);
  dispatch('mousemove', 400, 400);
  expect(editor.graph.getChildren(editor.state.currentPageId)).toHaveLength(2);
  live = false;
  owner.retire();
  owner.retire();
  expect(settle).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
  expect(editor.graph.getChildren(editor.state.currentPageId)).toEqual([original]);
  expect(editor.undo.isBatching).toBe(false);
  expect(editor.undo.canRedo).toBe(true);
  expect(target.captures.size).toBe(0);
  dispatch('mousedown', 500, 500);
  dispatch('mousemove', 600, 600);
  dispatch('mouseup', 600, 600);
  expect(editor.graph.getChildren(editor.state.currentPageId)).toEqual([original]);
});

test('a stale React input cleanup cannot unregister the replacement mounted pair', () => {
  harness = createDomHarness();
  const { editor, input, canvas } = harness;
  const owner = createProjectInputOwner(() => true);
  const oldRelease = vi.fn(() => input.detach());
  const oldSettle = vi.spyOn(input, 'settleInteractions');
  const oldUnregister = owner.registerInput(input, oldRelease, () => ({ width: 1200, height: 800 }));
  const replacement = createCanvasInput(editor, {});
  const nextRelease = vi.fn(() => replacement.detach());
  const settle = vi.spyOn(replacement, 'settleInteractions');
  const nextUnregister = owner.registerInput(replacement, nextRelease, () => ({ width: 600, height: 800 }));
  replacement.attach(canvas);
  oldUnregister();
  expect(owner.viewportSize()).toEqual({ width: 600, height: 800 });
  expect(oldRelease).toHaveBeenCalledOnce();
  expect(oldSettle).toHaveBeenCalledOnce();
  owner.settle();
  expect(settle).toHaveBeenCalledOnce();
  owner.retire();
  expect(owner.viewportSize()).toEqual({ width: 600, height: 800 });
  expect(nextRelease).toHaveBeenCalledOnce();
  nextUnregister();
});

test('late mount registration against a retired session releases itself synchronously', () => {
  harness = createDomHarness();
  const owner = createProjectInputOwner(() => false);
  const release = vi.fn(() => harness!.input.detach());
  const unregister = owner.registerInput(harness.input, release, () => ({ width: 1200, height: 800 }));
  expect(release).toHaveBeenCalledOnce();
  unregister();
  owner.retire();
  expect(release).toHaveBeenCalledOnce();
});
