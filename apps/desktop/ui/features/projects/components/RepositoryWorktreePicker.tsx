import { Button } from '@astryxdesign/core/Button';
import { Modal } from '../../../components/Modal.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { worktreeDisplayName } from '../../../entities/workspace/model/worktree-name.js';
import type { RepositoryWorktreeChoice } from '../model/repository-worktree-choice.js';

export function RepositoryWorktreePicker({ choice, operationActive = false }: {
  choice: RepositoryWorktreeChoice | null;
  operationActive?: boolean;
}): React.JSX.Element | null {
  if (!choice || operationActive) return null;
  return <Modal open title={`Choose a workspace in ${choice.repository.name}`}
    subtitle="Choose where this request should run, or create a new workspace."
    onClose={choice.onCancel} busy={choice.busy} width={480}
    footer={<div className="flex justify-end gap-2">
      <Button label="Cancel" variant="ghost" isDisabled={choice.busy} onClick={choice.onCancel} />
      <Button label="Create workspace" variant="primary" isDisabled={choice.busy} onClick={choice.onCreate} />
    </div>}>
    <div className="flex flex-col gap-2">
      {choice.threads.map(thread => <Button key={thread.id} label={worktreeDisplayName(thread)} variant="secondary"
        isDisabled={choice.busy} onClick={() => choice.onSelect(thread.id)} />)}
      {choice.threads.length === 0 && <p className="text-sm text-muted-foreground">This project has no available workspaces.</p>}
      {choice.error && <ErrorNotice title="Couldn't open this workspace" description={choice.error} />}
      {choice.busy && <p role="status" className="text-sm text-muted-foreground">Opening workspace...</p>}
    </div>
  </Modal>;
}
