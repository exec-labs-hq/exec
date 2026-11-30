import { createEditor, type Editor } from '@exec-studio/core/editor';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StudioProjectView } from '../model/project-view.js';
import { dispatchCanvasShortcut } from '../runtime/canvas-shortcuts.js';

const mounted: HTMLElement[] = [];
const editors: Editor[] = [];

afterEach(() => {
  while (mounted.length > 0) {
    mounted.pop()?.remove();
  }
  while (editors.length > 0) {
    editors.pop()?.dispose();
  }
});

function createHarness() {
  const editor = createEditor({ getViewportSize: () => ({ width: 800, height: 600 }) });
  editors.push(editor);
  const layer = editor.graph.createNode('RECTANGLE', editor.state.currentPageId, {
    name: 'Hero Box',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
  });
  editor.select([layer.id]);
  const deleteSpy = vi.spyOn(editor, 'deleteSelected');
  const undoSpy = vi.spyOn(editor.undo, 'undo');
  const setChromeHidden = vi.fn();
  const view = { editor } as unknown as StudioProjectView;
  const props = { isFocused: () => true, tab: { id: 't1', draft: false, readOnly: false } } as never;
  const options: Parameters<typeof dispatchCanvasShortcut>[1] = {
    latest: { current: { props, view } },
    togglePanelRef: { current: () => {} },
    workspaceRef: { current: null },
    clipboardRef: { current: { pasteAt: async () => {}, copySelection: async () => {}, cutSelection: async () => {} } },
    importRef: { current: async () => {} },
    editable: () => true,
    setPresetsOpen: () => {},
    setShowRulers: () => {},
    setChromeHidden,
    fail: () => {},
  };
  return { editor, layerId: layer.id, deleteSpy, undoSpy, setChromeHidden, options };
}

function dispatchFromTarget(
  target: HTMLElement,
  init: KeyboardEventInit,
  options: Parameters<typeof dispatchCanvasShortcut>[1],
): KeyboardEvent {
  let received!: KeyboardEvent;
  const onKeyDown = (event: KeyboardEvent) => {
    received = event;
    dispatchCanvasShortcut(event, options);
  };
  window.addEventListener('keydown', onKeyDown);
  try {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  } finally {
    window.removeEventListener('keydown', onKeyDown);
  }
  return received;
}

describe('dispatchCanvasShortcut modal guard', () => {
  it('ignores Backspace, Cmd+Z, and Cmd+. from inside a native <dialog open>', () => {
    const { editor, layerId, deleteSpy, undoSpy, setChromeHidden, options } = createHarness();
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Save';
    dialog.append(button);
    document.body.append(dialog);
    mounted.push(dialog);

    dispatchFromTarget(button, { key: 'Backspace', code: 'Backspace' }, options);
    dispatchFromTarget(button, { key: 'z', code: 'KeyZ', metaKey: true }, options);
    dispatchFromTarget(button, { key: '.', code: 'Period', metaKey: true }, options);

    expect(deleteSpy).not.toHaveBeenCalled();
    expect(editor.graph.getNode(layerId)).toBeDefined();
    expect(undoSpy).not.toHaveBeenCalled();
    expect(setChromeHidden).not.toHaveBeenCalled();
  });

  it('ignores Backspace, Cmd+Z, and Cmd+. from inside an aria-modal="true" surface', () => {
    const { editor, layerId, deleteSpy, undoSpy, setChromeHidden, options } = createHarness();
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Confirm';
    modal.append(button);
    document.body.append(modal);
    mounted.push(modal);

    dispatchFromTarget(button, { key: 'Backspace', code: 'Backspace' }, options);
    dispatchFromTarget(button, { key: 'z', code: 'KeyZ', metaKey: true }, options);
    dispatchFromTarget(button, { key: '.', code: 'Period', metaKey: true }, options);

    expect(deleteSpy).not.toHaveBeenCalled();
    expect(editor.graph.getNode(layerId)).toBeDefined();
    expect(undoSpy).not.toHaveBeenCalled();
    expect(setChromeHidden).not.toHaveBeenCalled();
  });

  it('still handles shortcuts from the canvas while an unrelated dialog is mounted elsewhere on the page', () => {
    const { editor, layerId, undoSpy, setChromeHidden, options } = createHarness();
    const other = document.createElement('dialog');
    other.setAttribute('open', '');
    const popover = document.createElement('div');
    popover.setAttribute('aria-modal', 'true');
    const board = document.createElement('div');
    board.tabIndex = 0;
    document.body.append(other, popover, board);
    mounted.push(other, popover, board);

    dispatchFromTarget(board, { key: 'z', code: 'KeyZ', metaKey: true }, options);
    dispatchFromTarget(board, { key: '.', code: 'Period', metaKey: true }, options);
    dispatchFromTarget(board, { key: 'Backspace', code: 'Backspace' }, options);

    expect(undoSpy).toHaveBeenCalledTimes(1);
    expect(setChromeHidden).toHaveBeenCalledTimes(1);
    expect(editor.graph.getNode(layerId)).toBeUndefined();
  });
});
