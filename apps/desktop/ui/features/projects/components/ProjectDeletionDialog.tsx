import { useId } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import type { ProjectDeletionDialogProps } from '../model/project-deletion.js';

/** Project removal remains one native operation; this surface only explains it. */
export function ProjectDeletionDialog({
  repository, loops, loopsStatus, onRetry, onClose, onDeleteRepository,
}: ProjectDeletionDialogProps): React.JSX.Element | null {
  const titleId = useId();
  const descriptionId = useId();
  if (!repository) return null;
  const affected = loops.filter((loop) => loop.projectId === repository.id);
  const confirm = (): void => {
    if (loopsStatus !== 'ready') return;
    const repositoryId = repository.id;
    onClose();
    onDeleteRepository(repositoryId);
  };

  return (
    <Dialog isOpen onOpenChange={(open) => {if (!open) onClose();}} purpose="form"
      role="alertdialog" aria-labelledby={titleId} aria-describedby={descriptionId} width={480}>
      <Layout content={
        <LayoutContent>
          <div className="flex flex-col gap-4">
            <Heading level={2} id={titleId}>{`Delete project "${repository.name}"?`}</Heading>
            <div id={descriptionId} className="flex flex-col gap-3 text-sm text-muted-foreground">
              <p>This removes the project from Exec.</p>
              {loopsStatus === 'loading' && <p role="status">Loading project Loops...</p>}
              {loopsStatus === 'error' && (
                <ErrorNotice
                  title="Couldn't load this project's Loops. Try again before deleting."
                  action={{ label: 'Try again', onClick: onRetry }}
                />
              )}
              {loopsStatus === 'ready' && affected.length > 0 && <>
                <p>All of its Loops will also be deleted:</p>
                <ul aria-label="Loops in this project" className="flex flex-col gap-2">
                  {affected.slice(0, 5).map((loop) => (
                    <li key={loop.id} className="flex items-start justify-between gap-3">
                      <span className="min-w-0 break-words text-foreground">{loop.name}</span>
                      {['queued', 'preparing', 'running'].includes(loop.latestRunPhase ?? '') &&
                        <span className="shrink-0 text-xs">working now</span>}
                    </li>
                  ))}
                </ul>
                {affected.length > 5 && <p>and {affected.length - 5} more</p>}
                <p>Running Loops are stopped and their schedules end.</p>
              </>}
            </div>
          </div>
        </LayoutContent>
      } footer={
        <LayoutFooter>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="ghost" label="Cancel" onClick={onClose} data-autofocus />
            <Button variant="ghost" className="text-destructive hover:bg-destructive/10"
              label="Delete project" isDisabled={loopsStatus !== 'ready'} onClick={confirm} />
          </div>
        </LayoutFooter>
      } />
    </Dialog>
  );
}
