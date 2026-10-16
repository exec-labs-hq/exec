import { useId } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { artifactDraftClose, useDraftCloseRequest } from '../runtime/draft-close-prompt.js';

/**
 * The question asked when an unsaved artifact is closed. Nothing happens until a person answers.
 * One with content offers Save or Keep as draft; an empty one has nothing to keep, so it offers Close.
 * Cancel takes focus, and is what Escape and a click outside answer.
 */
export function ArtifactDraftCloseDialog(): React.JSX.Element {
  const request = useDraftCloseRequest();
  const titleId = useId();
  const descriptionId = useId();
  const answer = artifactDraftClose.answer;
  const title = request?.title ?? '';
  return (
    <Dialog
      isOpen={request !== null}
      className="exec-modal exec-modal--compact"
      purpose="form"
      width={420}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onOpenChange={(open) => {
        if (!open) answer('cancel');
      }}
    >
      <Layout
        height="auto"
        content={
          <LayoutContent>
            <h2 id={titleId} className="text-base font-semibold text-foreground">
              {request?.empty ? 'Close this artifact?' : 'Save this artifact?'}
            </h2>
            <p id={descriptionId} className="mt-2 type-caption text-muted-foreground">
              {request?.empty
                ? `"${title}" is empty, so nothing will be kept.`
                : `"${title}" is not saved yet. Save adds it to your project. Keep as draft closes it and lets you reopen it later from Open artifact.`}
            </p>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <div className="flex items-center justify-end gap-2">
              <Button label="Cancel" variant="ghost" data-autofocus onClick={() => answer('cancel')} />
              {request?.empty ? (
                <Button label="Close" variant="primary" onClick={() => answer('discard')} />
              ) : (
                <>
                  <Button label="Keep as draft" variant="secondary" onClick={() => answer('keep')} />
                  <Button label="Save" variant="primary" onClick={() => answer('save')} />
                </>
              )}
            </div>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
