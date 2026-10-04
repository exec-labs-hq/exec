import { Button } from '@astryxdesign/core/Button';

import { Modal } from '../../../components/Modal.js';
import type { ReviewDestination, ReviewRequest } from '../model/review-request.js';
import { reviewModalTitle } from '../model/review-request.js';
import { useReviewAgentSelection } from '../runtime/useReviewAgentSelection.js';
import { ReviewAgentList } from './ReviewAgentList.js';
import { ReviewModelConfigRow } from './ReviewModelConfigRow.js';

export interface ReviewRequestModalProps {
  open: boolean;
  request: ReviewRequest | null;
  threadId: string | null;
  busy?: boolean;
  error?: string | null;
  onClose: () => void;
  onSubmit: (destination: ReviewDestination) => void;
}

/**
 * Starts one review: one coding agent, one model, and one effort. The review
 * runs as an ordinary chat or terminal session that uses the review skill.
 */
export function ReviewRequestModal({
  open,
  request,
  threadId,
  busy = false,
  error = null,
  onClose,
  onSubmit,
}: ReviewRequestModalProps): React.JSX.Element {
  const isAvailable = open && request !== null;
  const {
    agents,
    selectedKey,
    selectedAgent,
    models,
    loadingModels,
    effectiveModelId,
    efforts,
    effectiveEffort,
    canSubmit,
    selectAgent,
    selectModel,
    selectEffort,
    createDestination,
  } = useReviewAgentSelection(isAvailable, threadId);

  const handleSubmit = (): void => {
    const destination = createDestination();
    if (destination) onSubmit(destination);
  };

  return (
    <Modal
      open={isAvailable}
      title={reviewModalTitle(request?.scope ?? 'worktree')}
      subtitle="Choose an agent to review this work."
      onClose={onClose}
      onSubmit={handleSubmit}
      busy={busy}
      width={520}
      density="default"
      purpose="form"
      footer={(
        <div className="flex items-center justify-end gap-2">
          <Button
            label="Cancel"
            variant="secondary"
            size="sm"
            onClick={onClose}
            isDisabled={busy}
          />
          <Button
            type="submit"
            label="Start review"
            variant="primary"
            size="sm"
            isLoading={busy}
            isDisabled={!canSubmit || busy}
          />
        </div>
      )}
    >
      <div className="space-y-4">
        {error && (
          <div role="alert" className="rounded-card border border-danger/30 bg-danger/10 px-3.5 py-2.5 type-caption text-danger">
            {error}
          </div>
        )}

        <div>
          <p className="mb-1.5 px-0.5 type-hint font-medium text-muted-foreground">Coding agent</p>
          <ReviewAgentList
            agents={agents}
            selectedKey={selectedKey}
            disabled={busy}
            onSelect={selectAgent}
          />
        </div>

        {selectedAgent && (
          <div>
            <p className="mb-1.5 px-0.5 type-hint font-medium text-muted-foreground">Model and effort</p>
            <ReviewModelConfigRow
              agent={selectedAgent}
              models={models}
              loading={loadingModels}
              selectedModelId={effectiveModelId}
              efforts={efforts}
              selectedEffort={effectiveEffort}
              disabled={busy}
              onSelectModel={selectModel}
              onSelectEffort={selectEffort}
            />
          </div>
        )}
      </div>
    </Modal>
  );
}
