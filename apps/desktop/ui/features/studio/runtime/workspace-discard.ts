export type DraftCloseChoice = 'save' | 'keep' | 'discard' | 'cancel';

export interface DraftCloseRequest {
  tabId: string;
  title: string;
  /** What the project is called in the question: a canvas, or a video from the editor. */
  noun: 'video' | 'canvas';
  /** Nothing to save: the dialog offers Close instead of Save and Keep as draft. */
  empty: boolean;
}

/**
 * One close decision at a time. A second request cancels without changing the first question, so a
 * double close cannot stack dialogs or settle the wrong canvas.
 */
export function createDraftClosePrompt(notify: () => void) {
  let open: { request: DraftCloseRequest; settle: (choice: DraftCloseChoice) => void } | null = null;
  const closedEmpty = new Set<string>();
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
      if (choice === 'discard' && pending.request.empty) closedEmpty.add(pending.request.tabId);
      else closedEmpty.delete(pending.request.tabId);
      pending.settle(choice);
      notify();
    },
    /**
     * True once for a discard that follows Close on a canvas that was empty when asked. That discard stays
     * conditional, so content that arrives meanwhile keeps the draft. Any other discard is the person's choice.
     */
    consumeEmptyClose(tabId: string): boolean {
      return closedEmpty.delete(tabId);
    },
  };
}
