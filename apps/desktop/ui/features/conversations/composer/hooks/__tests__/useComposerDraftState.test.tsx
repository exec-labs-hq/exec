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

test('late delivery clears the submitted draft while preserving a newer draft with the same text', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement('div'));
  let draft!: ReturnType<typeof useComposerDraftState>;
  function Probe(): null {
    draft = useComposerDraftState({ initialPastedTextAttachments: [], initialText: 'Review the README.' });
    return null;
  }
  try {
    await act(async () => root.render(<Probe />));
    const finishFirst = draft.clearDraftIfUnchanged;
    await act(async () => draft.setText(''));
    await act(async () => draft.setText('Review the README.'));
    await act(async () => finishFirst());
    expect(draft.text).toBe('Review the README.');
    await act(async () => draft.clearDraftIfUnchanged());
    expect(draft.text).toBe('');
  } finally { await act(async () => root.unmount()); }
});
