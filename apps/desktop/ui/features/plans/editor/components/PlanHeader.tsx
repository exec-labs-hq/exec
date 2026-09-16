import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import { FastForwardGlyph, PlanGlyph } from '../../../../components/icons/index.js';
import { DocumentModeButton, MarkdownFormatControls, type DocumentMode } from '../../../workspace/documents/toolbar/public.js';
import type { CanvasApi } from '../../../workspace/documents/canvas/public.js';
import type { DraftState, PublishState } from '../model/plan-status.js';
import type { RemotePlan } from '../../model/contracts.js';
import { planHeaderStatusSlot } from './plan-header-status.js';

/** Confirmation and Run share the same single-action admission window. */
export function canConfirmPlan(
  hasOrganization: boolean,
  hasBinding: boolean,
  isPublishing: boolean,
  isRunSubmitting: boolean,
): boolean {
  return hasOrganization && hasBinding && !isPublishing && !isRunSubmitting;
}

/** The Plan's compact command bar for identity, status, formatting, and actions. */
export function PlanHeader({
  plan,
  publish,
  draft,
  hasBinding,
  hasOrganization,
  contentDrift,
  planKey,
  onConfirm,
  onRetryIndex,
  documentMode,
  onDocumentModeChange,
  canvas,
  formattingDisabled,
  contents,
  canRun,
  runTooltip,
  isRunSubmitting,
  onRun,
}: {
  plan: RemotePlan;
  publish: PublishState;
  draft: DraftState;
  hasBinding: boolean;
  hasOrganization: boolean;
  contentDrift: boolean;
  planKey: string;
  onConfirm: () => void;
  onRetryIndex: () => void;
  documentMode: DocumentMode;
  onDocumentModeChange: (mode: DocumentMode) => void;
  canvas: { current: CanvasApi | null };
  formattingDisabled: boolean;
  contents?: React.ReactNode;
  canRun: boolean;
  runTooltip: string;
  isRunSubmitting: boolean;
  onRun: () => void;
}): React.JSX.Element {
  const slot = planHeaderStatusSlot(publish, draft, hasBinding, contentDrift, onRetryIndex);
  const isWriting = documentMode === 'developer';
  const isPublishing = publish.kind === 'publishing';
  const canConfirm = canConfirmPlan(hasOrganization, hasBinding, isPublishing, isRunSubmitting);
  const confirmTooltip = isPublishing
    ? 'Confirming…'
    : isRunSubmitting
      ? 'A plan action is already in progress.'
      : !hasBinding
        ? 'Choose Plan with AI to connect a workspace, then confirm.'
        : 'Confirm plan';
  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
      <div className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
        <Icon icon={PlanGlyph} size="xsm" color="inherit" />
        <span className="type-mono text-foreground">{planKey}</span>
      </div>
      {isWriting && (
        <>
          <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" />
          <MarkdownFormatControls canvas={canvas} readOnly={formattingDisabled} />
        </>
      )}
      <div className="ml-auto flex min-w-0 items-center gap-2">
        {slot && (
          <span className="flex min-w-0 items-center gap-1.5 type-micro">
            {slot.loading && <LoadingIndicator size="sm" label="Saving plan" visuallyHidden />}
            <span className={`truncate ${slot.tone}`}>{slot.text}</span>
            {slot.action && (
              <button
                type="button"
                onClick={slot.action.onClick}
                className="shrink-0 text-warning underline-offset-2 hover:underline"
              >
                {slot.action.label}
              </button>
            )}
          </span>
        )}
        <div className="flex shrink-0 items-center gap-1">
          <DocumentModeButton mode={documentMode} onChange={onDocumentModeChange} />
          {contents}
          <Tooltip content={confirmTooltip} hasHoverIndication={false}>
            <button
              type="button"
              disabled={!canConfirm}
              onClick={onConfirm}
              className="flex h-7 items-center gap-1.5 rounded-compact-control bg-muted px-2.5 type-button text-foreground transition-colors duration-(--duration-fast) enabled:hover:bg-muted-foreground/15 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              {isPublishing && <LoadingIndicator size="sm" label="Confirming plan" visuallyHidden />}
              <span>Confirm</span>
            </button>
          </Tooltip>
          <Tooltip content={runTooltip} hasHoverIndication={false}>
            <button
              type="button"
              aria-label="Run plan"
              disabled={!canRun}
              onClick={onRun}
              className="flex h-7 items-center gap-1 rounded-compact-control bg-primary px-2 type-button text-primary-foreground transition-[opacity,transform] duration-(--duration-fast) enabled:hover:opacity-90 enabled:active:scale-95 disabled:bg-muted disabled:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              <span>Run</span>
              <Icon icon={FastForwardGlyph} size="xsm" color="inherit" />
            </button>
          </Tooltip>
        </div>
      </div>
    </header>
  );
}
