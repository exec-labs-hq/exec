import { describe, expect, it, vi } from 'vitest';
import type { Editor } from '@exec-studio/core/editor';
import { dispatchProjectShortcut } from '../runtime/project-shortcuts.js';

const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', { cancelable: true, ...init });
function setup(tab: { draft?: boolean; readOnly?: boolean } = {}, canEdit = true) {
  const undo = { undo: vi.fn(), redo: vi.fn() };
  const publishNamed = vi.fn(async () => 'saved');
  const ctx = { editor: { undo } as unknown as Editor, tab: { id: 't1', ...tab }, canEdit, publishNamed };
  return { undo, publishNamed, ctx };
}

describe('the shortcuts every Studio surface shares', () => {
  it('saves an unsaved project on Cmd+S and consumes the key', () => {
    const { ctx, publishNamed } = setup({ draft: true });
    const event = key({ key: 's', metaKey: true });
    expect(dispatchProjectShortcut(event, ctx)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(publishNamed).toHaveBeenCalledExactlyOnceWith('t1');
  });

  it.each([
    ['a saved project', {}],
    ['a view-only draft', { draft: true, readOnly: true }],
  ])('leaves Cmd+S alone for %s', (_name, tab) => {
    const { ctx, publishNamed } = setup(tab);
    const event = key({ key: 's', ctrlKey: true });
    expect(dispatchProjectShortcut(event, ctx)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(publishNamed).not.toHaveBeenCalled();
  });

  it('undoes on Cmd+Z and redoes on Cmd+Shift+Z', () => {
    const { ctx, undo } = setup();
    expect(dispatchProjectShortcut(key({ key: 'z', metaKey: true }), ctx)).toBe(true);
    expect(undo.undo).toHaveBeenCalledOnce();
    expect(dispatchProjectShortcut(key({ key: 'Z', metaKey: true, shiftKey: true }), ctx)).toBe(true);
    expect(undo.redo).toHaveBeenCalledOnce();
  });

  it('does not undo a project that cannot be edited', () => {
    const { ctx, undo } = setup({}, false);
    const event = key({ key: 'z', metaKey: true });
    expect(dispatchProjectShortcut(event, ctx)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(undo.undo).not.toHaveBeenCalled();
  });

  it.each([
    ['a plain z', { key: 'z' }],
    ['Cmd+Alt+Z', { key: 'z', metaKey: true, altKey: true }],
    ['Cmd+X', { key: 'x', metaKey: true }],
  ])('ignores %s', (_name, init) => {
    const { ctx, undo, publishNamed } = setup({ draft: true });
    expect(dispatchProjectShortcut(key(init), ctx)).toBe(false);
    expect(undo.undo).not.toHaveBeenCalled();
    expect(publishNamed).not.toHaveBeenCalled();
  });
});
