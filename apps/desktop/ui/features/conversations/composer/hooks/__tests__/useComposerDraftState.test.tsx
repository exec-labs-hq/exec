import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { useComposerDraftState } from '../useComposerDraftState.js';

test('the same handed-over text is applied again once the first hand-over has been taken', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  const root = createRoot(host);
  let draft!: ReturnType<typeof useComposerDraftState>;
  const taken = vi.fn();
  function Probe({ initialText }: { initialText: string }): null {
    draft = useComposerDraftState({ initialPastedTextAttachments: [], initialText, onInitialTextApplied: taken });
    return null;
  }
  const offer = (initialText: string) => act(async () => root.render(<Probe initialText={initialText} />));
  try {
    await offer('Write an essay');
    expect(draft.text).toBe('Write an essay');
    expect(taken).toHaveBeenCalledTimes(1);
    await offer('');
    await act(async () => draft.setText(''));
    await offer('Write an essay');
    expect(draft.text).toBe('Write an essay');
    expect(taken).toHaveBeenCalledTimes(2);
    await offer('Write an essay');
    expect(taken).toHaveBeenCalledTimes(2);
  } finally { await act(async () => root.unmount()); }
});
