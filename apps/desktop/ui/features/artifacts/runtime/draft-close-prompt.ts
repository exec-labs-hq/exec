import { useSyncExternalStore } from 'react';

export type DraftCloseChoice = 'save' | 'keep' | 'discard' | 'cancel';

export interface DraftCloseRequest {
  tabId: string;
  title: string;
  /** Nothing was ever written, so there is nothing worth keeping: the dialog offers Close instead. */
  empty: boolean;
}

/**
 * One close question at a time. A second request answers `cancel` without disturbing the first,
 * so a double click cannot stack dialogs or settle the wrong artifact.
 */
export function createDraftClosePrompt() {
  let open: { request: DraftCloseRequest; settle: (choice: DraftCloseChoice) => void } | null = null;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    get: (): DraftCloseRequest | null => open?.request ?? null,
    ask(request: DraftCloseRequest): Promise<DraftCloseChoice> {
      if (open) return Promise.resolve('cancel');
      return new Promise<DraftCloseChoice>((settle) => {
        open = { request, settle };
        notify();
      });
    },
    answer(choice: DraftCloseChoice): void {
      const pending = open;
      if (!pending) return;
      open = null;
      pending.settle(choice);
      notify();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const artifactDraftClose = createDraftClosePrompt();

export function useDraftCloseRequest(): DraftCloseRequest | null {
  return useSyncExternalStore(artifactDraftClose.subscribe, artifactDraftClose.get);
}
