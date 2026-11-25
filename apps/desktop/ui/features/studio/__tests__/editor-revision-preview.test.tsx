import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import type { Editor } from '@exec-studio/core/editor';
import { useEditorRevision } from '../runtime/useEditorRevision.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function fakeEditor() {
  const listeners = new Map<string, Set<() => void>>();
  const editor = {
    onEditorEvent(name: string, fn: () => void) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(fn);
      return () => listeners.get(name)!.delete(fn);
    },
  } as unknown as Editor;
  return { editor, emit: (name: string) => listeners.get(name)?.forEach((fn) => fn()) };
}

describe('useEditorRevision during a drag', () => {
  async function revisions(options?: { preview?: boolean }) {
    const { editor, emit } = fakeEditor();
    const seen: number[] = [];
    function Probe() {
      seen.push(useEditorRevision(editor, options));
      return null;
    }
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => root.render(<Probe />));
    const before = seen.at(-1)!;
    // A drag moves the node through previews; it commits a real update only on release.
    await act(async () => emit('node:previewUpdated'));
    const during = seen.at(-1)!;
    await act(async () => emit('node:updated'));
    const after = seen.at(-1)!;
    await act(async () => root.unmount());
    return { before, during, after };
  }

  it('follows live node previews for an overlay that sits on a node', async () => {
    const { before, during, after } = await revisions({ preview: true });
    expect(during).toBe(before + 1);
    expect(after).toBe(during + 1);
  });

  it('ignores previews unless asked, so other panels do not render per pointer move', async () => {
    const { before, during } = await revisions();
    expect(during).toBe(before);
  });
});
