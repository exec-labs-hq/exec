import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import type { DraftCloseChoice, DraftCloseRequest } from '../runtime/workspace-discard.js';

/**
 * The question asked when an unsaved canvas or video is closed. No closing operation starts until a person answers.
 * A draft with content offers Save, Keep as draft, or confirmed Delete draft; an empty one only offers Close.
 * Cancel is the safe focus target and also what Escape and a click outside answer.
 */
export function CanvasDraftCloseDialog({ request, onAnswer }: {
  request: DraftCloseRequest | null;
  onAnswer: (choice: DraftCloseChoice) => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const [confirmingFor, setConfirmingFor] = useState<string | null>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const confirming = Boolean(request && !request.empty && confirmingFor === request.tabId);
  useEffect(() => {
    if (confirming) confirmCancelRef.current?.focus();
  }, [confirming]);
  const answer = (choice: DraftCloseChoice) => { setConfirmingFor(null); onAnswer(choice); };
  const title = request?.title ?? '';
  const noun = request?.noun ?? 'canvas';
  const heading = request?.empty
    ? `Close this ${noun}?`
    : confirming ? `Delete this ${noun} draft?` : `Save this ${noun}?`;
  return <Dialog isOpen={request !== null} className="exec-modal exec-modal--compact" purpose="form" width={460}
    role="alertdialog" aria-labelledby={titleId} aria-describedby={descriptionId} onOpenChange={open => { if (!open) answer('cancel'); }}>
    <Layout height="auto"
      content={<LayoutContent>
        <h2 id={titleId} className="type-message font-semibold text-foreground">{heading}</h2>
        <p id={descriptionId} className="mt-2 type-caption text-muted-foreground">
          {request?.empty
            ? `"${title}" is empty, so nothing will be kept.`
            : confirming
              ? `"${title}" has unsaved work. Deleting this draft removes it for good and cannot be undone.`
              : `"${title}" is not saved yet. Save keeps it in your saved work. Keep as draft closes it so you can reopen it later.`}
        </p>
      </LayoutContent>}
      footer={<LayoutFooter>
        {request?.empty ? (
          <div className="flex items-center justify-end gap-2">
            <Button label="Cancel" variant="ghost" size="sm" data-autofocus onClick={() => answer('cancel')} />
            <Button label="Close" variant="primary" size="sm" onClick={() => answer('discard')} />
          </div>
        ) : confirming ? (
          <div className="flex items-center justify-end gap-2">
            <Button ref={confirmCancelRef} label="Cancel" variant="ghost" size="sm" data-autofocus onClick={() => setConfirmingFor(null)} />
            <Button label="Keep as draft" variant="secondary" size="sm" onClick={() => answer('keep')} />
            <Button label="Delete draft" variant="destructive" size="sm" onClick={() => answer('discard')} />
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <Button label="Delete draft" variant="ghost" size="sm" className="text-danger" onClick={() => request && setConfirmingFor(request.tabId)} />
            <div className="flex items-center gap-2">
              <Button label="Cancel" variant="ghost" size="sm" data-autofocus onClick={() => answer('cancel')} />
              <Button label="Keep as draft" variant="secondary" size="sm" onClick={() => answer('keep')} />
              <Button label="Save" variant="primary" size="sm" onClick={() => answer('save')} />
            </div>
          </div>
        )}
      </LayoutFooter>} />
  </Dialog>;
}
