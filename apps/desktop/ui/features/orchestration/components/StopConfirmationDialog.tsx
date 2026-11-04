import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';

import { Modal } from '../../../components/Modal.js';
import type { StopPreview } from '../model/contracts.js';
import { stopConfirmationCopy, type StopConfirmationCopy } from '../model/stop-confirmation.js';

export interface StopConfirmationDialogProps {
  preview: StopPreview | null;
  targetTitle: string;
  checking: boolean;
  pending: boolean;
  error: string | null;
  canConfirm: boolean;
  needsPreviewRefresh: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  /** Optional wording variant for a surface with its own vocabulary. Project copy is the default. */
  copy?: StopConfirmationCopy;
}

/** Accessible, scope-specific confirmation for a daemon-owned stop preview. */
export function StopConfirmationDialog({
  preview,
  targetTitle,
  checking,
  pending,
  error,
  canConfirm,
  needsPreviewRefresh,
  onCancel,
  onConfirm,
  copy: copyOverride,
}: StopConfirmationDialogProps): React.JSX.Element | null {
  if (!preview) return null;
  const copy = copyOverride ?? stopConfirmationCopy(preview, targetTitle);

  return (
    <Modal
      open
      title={copy.title}
      onClose={onCancel}
      onSubmit={onConfirm}
      busy={pending}
      width={460}
      density="compact"
      purpose="form"
      footer={(
        <HStack hAlign="end" gap={2}>
          <Button
            label="Keep working"
            variant="secondary"
            size="sm"
            data-autofocus="true"
            onClick={onCancel}
            isDisabled={pending}
          />
          <Button
            type="submit"
            label={pending ? copy.pendingActionLabel : checking ? 'Checking affected work...' : needsPreviewRefresh ? 'Refresh affected work' : error && canConfirm ? 'Try again' : copy.actionLabel}
            variant="destructive"
            size="sm"
            isLoading={pending}
            isDisabled={pending || checking || !canConfirm}
          />
        </HStack>
      )}
    >
      <VStack gap={3}>
        {copy.paragraphs.map((paragraph) => (
          <p key={paragraph} className="type-caption text-muted-foreground">{paragraph}</p>
        ))}
        {error && (
          <p role="alert" className="rounded-sm border border-danger/30 bg-danger/10 px-3 py-2 type-caption text-danger">
            {error}
          </p>
        )}
      </VStack>
    </Modal>
  );
}
