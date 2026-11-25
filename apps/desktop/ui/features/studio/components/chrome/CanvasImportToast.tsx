import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import type { CanvasImportToastData } from '../../model/import-notice.js';

/**
 * Floating Astryx toast for image import limits, format errors, and partial-batch skips.
 * Rendered outside hidden-chrome guards so keyboard/drop/paste feedback is always visible.
 */
export function CanvasImportToast({
  toast,
  onDismiss,
}: {
  toast: CanvasImportToastData | null;
  onDismiss?: () => void;
}) {
  if (!toast) return null;
  const title = toast.badge ? `${toast.title} (${toast.badge})` : toast.title;
  return (
    <ErrorNotice
      status={toast.tone === 'warning' ? 'warning' : 'error'}
      title={title}
      description={toast.description}
      onDismiss={onDismiss}
    />
  );
}
