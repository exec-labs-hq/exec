import { useId } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import type { DraftCloseChoice, DraftCloseRequest } from '../runtime/workspace-discard.js';

/**
 * The question asked when an unsaved canvas is closed. No closing operation starts until a person answers.
 * A canvas with content offers Save or Keep as draft; an empty one has nothing worth keeping, so it only offers Close.
 * Cancel is the safe focus target and also what Escape and a click outside answer.
 */
export function CanvasDraftCloseDialog({ request, onAnswer }: {
  request: DraftCloseRequest | null;
  onAnswer: (choice: DraftCloseChoice) => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const title = request?.title ?? '';
  const heading = request?.empty ? 'Close this canvas?' : 'Save this canvas?';
  return <Dialog isOpen={request !== null} className="exec-modal exec-modal--compact" purpose="form" width={420}
    role="alertdialog" aria-labelledby={titleId} aria-describedby={descriptionId} onOpenChange={open => { if (!open) onAnswer('cancel'); }}>
    <Layout height="auto"
      content={<LayoutContent>
        <h2 id={titleId} className="text-base font-semibold text-foreground">{heading}</h2>
        <p id={descriptionId} className="mt-2 type-caption text-muted-foreground">
          {request?.empty
            ? `"${title}" is empty, so nothing will be kept.`
            : `"${title}" is not saved yet. Save adds it to your project. Keep as draft closes it and lets you reopen it later from Open canvas.`}
        </p>
      </LayoutContent>}
      footer={<LayoutFooter>
        <div className="flex items-center justify-end gap-2">
          <Button label="Cancel" variant="ghost" data-autofocus onClick={() => onAnswer('cancel')} />
          {request?.empty
            ? <Button label="Close" variant="primary" onClick={() => onAnswer('discard')} />
            : <>
              <Button label="Keep as draft" variant="secondary" onClick={() => onAnswer('keep')} />
              <Button label="Save" variant="primary" onClick={() => onAnswer('save')} />
            </>}
        </div>
      </LayoutFooter>} />
  </Dialog>;
}
