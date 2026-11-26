import { useEffect, useRef } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { ImportGlyph } from '../../../../components/icons/index.js';
import type { MotionGuide } from '../../../../platform/tauri/studio/motion-import.js';
import { ChromeButton } from '../../components/chrome/ChromeButton.js';
import type { CanvasOpenPickerProps } from '../../model/open-picker.js';
import { useLiveSession } from '../../runtime/useLiveSession.js';
import { useMotionImport, type MotionImportFlow } from '../../runtime/useMotionImport.js';
import { MotionGuideDialog } from './MotionGuideDialog.js';
import { MotionImportReviewDialog } from './MotionImportReviewDialog.js';

/** Renders the review modal, read-only guide dialog, and typed error toast for a motion import flow. */
export function MotionImportDialogs({
  flow,
  onUseGuideAsReference,
}: {
  flow: MotionImportFlow;
  onUseGuideAsReference?: (guide: MotionGuide, brief: string) => void;
}) {
  const showReview = flow.phase === 'inspecting' || flow.phase === 'review' || flow.phase === 'importing';
  return <>
    {showReview && (
      <MotionImportReviewDialog
        phase={flow.phase}
        plan={flow.review?.plan ?? null}
        onConfirm={() => void flow.confirmImport()}
        onImportRendered={() => void flow.importRendered()}
        onCancel={flow.cancel}
      />
    )}
    {flow.error && (
      <ErrorNotice
        title={flow.error.title}
        description={flow.error.description}
        action={flow.error.renderedClip ? {
          label: 'Import as rendered clip',
          onClick: () => flow.importRendered(),
        } : {
          label: flow.error.actionLabel,
          onClick: () => flow.start(flow.error?.retryFolder),
        }}
        secondaryAction={flow.error.renderedClip ? {
          label: flow.error.actionLabel,
          onClick: () => flow.start(flow.error?.retryFolder),
        } : flow.error.secondaryLabel ? {
          label: flow.error.secondaryLabel,
          onClick: () => flow.start(),
        } : undefined}
        onDismiss={flow.dismissError}
      />
    )}
    {flow.guide && (
      <MotionGuideDialog
        guide={flow.guide}
        onClose={flow.dismissGuide}
        onUseAsReference={onUseGuideAsReference}
      />
    )}
  </>;
}

/** Toolbar action that imports a motion folder into this editable video's workspace. */
export function EditorMotionImport({
  tab,
  openCanvas,
  onCompose,
}: Pick<CanvasOpenPickerProps, 'tab' | 'openCanvas'> & { onCompose?: (prompt: string) => void }) {
  const live = useLiveSession(tab);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef(false);

  const flow = useMotionImport({
    getThreadId: () => tab.threadId,
    canStart: () => !tab.readOnly && Boolean(live()?.isCurrent() && live()?.getCanEdit()),
    captureGuard: () => {
      const session = live();
      return () => Boolean(session && live() === session && session.isCurrent() && session.getCanEdit());
    },
    openProject: (slug, projectId, isCurrent, threadId) =>
      openCanvas(slug, projectId, isCurrent, false, 'editor', threadId),
    onPickerCancelled: () => { restoreFocusRef.current = true; },
  });

  useEffect(() => {
    if (!flow.busy && restoreFocusRef.current) {
      restoreFocusRef.current = false;
      buttonRef.current?.focus();
    }
  }, [flow.busy]);

  const label = flow.phase === 'importing' ? 'Importing...' : flow.phase === 'inspecting' ? 'Checking...' : 'Import motion';
  return <>
    <ChromeButton ref={buttonRef} size="barText" disabled={flow.busy} aria-busy={flow.busy} onClick={() => void flow.start()}>
      <Icon icon={ImportGlyph} size="xsm" color="inherit" /> {label}
    </ChromeButton>
    <MotionImportDialogs flow={flow} onUseGuideAsReference={onCompose ? (_guide, brief) => onCompose(brief) : undefined} />
  </>;
}
