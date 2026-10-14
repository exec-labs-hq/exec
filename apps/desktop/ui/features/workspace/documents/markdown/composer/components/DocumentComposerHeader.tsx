import { Icon } from '@astryxdesign/core/Icon';

import { LoadingIndicator } from '../../../../../../components/LoadingIndicator.js';
import { UndoGlyph } from '../../../../../../components/icons/index.js';
import {
  HarnessModelPicker,
  type HarnessModelPickerKind,
} from '../../../../../conversations/composer/public.js';
import type { HarnessSelection } from '../../../../../conversations/composer/selection/public.js';
import {
  PromptDestinationPicker,
  type PromptDestinationOptions,
} from '../../../../../conversations/public.js';
import type {
  DocumentAgentPhase,
  DocumentAgentRecovery,
} from '../../../agent/model/contracts.js';
import type { DocumentComposerPickerKind } from '../model/contracts.js';

/** The status, target, and selection row above the document instruction input. */
export function DocumentComposerHeader({
  activity,
  agentLabel,
  busyElsewhere,
  canRevert,
  elapsed,
  notice,
  onDismissNotice,
  onOpenAgentSettings,
  onOpenBusyDocument,
  onRevert,
  phase,
  picker,
  pickerDestination,
  recovery,
  selection,
  setPicker,
  showNotice,
}: {
  activity: string | null;
  agentLabel: string;
  busyElsewhere: boolean;
  canRevert: boolean;
  elapsed: string | null;
  notice: string | null;
  onDismissNotice: () => void;
  onOpenAgentSettings: () => void;
  onOpenBusyDocument: () => void;
  onRevert: () => void;
  phase: DocumentAgentPhase | null;
  picker: DocumentComposerPickerKind | null;
  pickerDestination: PromptDestinationOptions | null;
  recovery: DocumentAgentRecovery | null;
  selection: HarnessSelection;
  setPicker: (picker: DocumentComposerPickerKind | null) => void;
  showNotice: boolean;
}): React.JSX.Element {
  const working = phase !== null;
  return (
    <div className="flex h-9 shrink-0 items-center gap-2 px-3">
      {!working ? (
        <HarnessModelPicker
          inventory={selection.items}
          inventoryLoading={selection.status === 'loading'}
          harnessId={selection.harnessId || null}
          modelId={selection.modelId || null}
          models={selection.models}
          modelsLoading={selection.modelsLoading}
          modelsLoadFailed={selection.modelsLoadFailed}
          picker={picker === 'harness' || picker === 'model' ? picker : null}
          onPickerChange={setPicker as (picker: HarnessModelPickerKind | null) => void}
          onHarnessChange={selection.chooseHarness}
          onModelChange={selection.chooseModel}
          onRetryModels={selection.retryModels}
          onOpenAgentSettings={onOpenAgentSettings}
        />
      ) : recovery ? <span aria-hidden="true" className="flex-1" /> : (
        <>
          <LoadingIndicator
            label={`${agentLabel} is editing this document${elapsed ? ` \u00b7 ${elapsed}` : ''}`}
            className="min-w-0 shrink-0 px-1 type-caption text-muted-foreground"
            labelClassName="truncate"
          />
          {activity && <p aria-live="polite" className="min-w-0 flex-1 truncate text-right type-micro text-muted-foreground/80">{activity}</p>}
        </>
      )}

      {!working && busyElsewhere && <div className="flex min-w-0 flex-1 items-center gap-1.5 px-1">
        <p className="min-w-0 truncate type-caption text-muted-foreground">An agent is editing another document.</p>
        <button type="button" onClick={onOpenBusyDocument} className="shrink-0 rounded-sm border border-border px-2 py-0.5 type-micro text-foreground transition-colors duration-(--duration-fast) interactive-surface">Go to it</button>
      </div>}

      {showNotice && <div className="ml-auto flex min-w-0 items-center gap-1.5 pl-2">
        <p className="min-w-0 truncate type-micro text-muted-foreground">{notice}</p>
        {canRevert && <button type="button" onClick={onRevert} className="flex shrink-0 items-center gap-1 rounded-sm px-1.5 py-0.5 type-micro text-foreground transition-colors duration-(--duration-fast) interactive-surface"><Icon icon={UndoGlyph} size="xsm" color="inherit" />Revert</button>}
        <button type="button" aria-label="Dismiss" onClick={onDismissNotice} className="shrink-0 rounded-sm px-1.5 py-0.5 type-micro text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground">Dismiss</button>
      </div>}

      {pickerDestination && <div className={'flex min-w-0 items-center pl-2 ' + (showNotice ? '' : 'ml-auto')}>
        <PromptDestinationPicker options={pickerDestination} open={picker === 'destination'} onOpenChange={(open) => setPicker(open ? 'destination' : null)} />
      </div>}
    </div>
  );
}
