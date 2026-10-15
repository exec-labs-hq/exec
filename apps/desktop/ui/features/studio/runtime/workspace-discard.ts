export type DraftCloseChoice = 'save' | 'keep' | 'discard' | 'cancel';

export interface DraftCloseRequest {
  tabId: string;
  title: string;
  /** Nothing to save: the dialog offers Close instead of Save and Keep as draft. */
  empty: boolean;
}

/**
 * One close decision at a time. A second request cancels without changing the first question, so a
 * double close cannot stack dialogs or settle the wrong canvas.
 */
export function createDraftClosePrompt(notify: () => void) {
  let open: { request: DraftCloseRequest; settle: (choice: DraftCloseChoice) => void } | null = null;
  return {
    get request(): DraftCloseRequest | null {
      return open?.request ?? null;
    },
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
  };
}
