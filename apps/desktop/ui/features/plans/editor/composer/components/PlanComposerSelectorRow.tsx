import type { RefObject } from 'react';

import { LoadingIndicator } from '../../../../../components/LoadingIndicator.js';
import { ModeToggle } from '../../../../../components/ModeToggle.js';
import {
  HarnessModelPicker,
  type HarnessModelPickerKind,
} from '../../../../conversations/composer/public.js';

import type { ComposerMode, PlanComposerProps } from '../model/contracts.js';
import { MODES } from '../model/presentation.js';

interface PlanComposerSelectorRowProps extends Pick<
  PlanComposerProps,
  | 'agentSelectionAvailable'
  | 'agentSelectionError'
  | 'agents'
  | 'isAgentWorking'
  | 'mode'
  | 'models'
  | 'modelsLoadFailed'
  | 'modelsLoading'
  | 'notice'
  | 'onAgentChange'
  | 'onModeChange'
  | 'onModelChange'
  | 'onOpenAgentSettings'
  | 'onRetryAgentSelection'
  | 'onRetryModels'
  | 'onTerminalAgentChange'
  | 'selectedAgent'
  | 'selectedModel'
  | 'terminalAgent'
  | 'terminalAgents'
> {
  canChangeMode: boolean;
  picker: HarnessModelPickerKind | null;
  onPickerChange: (picker: HarnessModelPickerKind | null) => void;
  recoveryActive: boolean;
  selectorRef: RefObject<HTMLDivElement | null>;
}

/** View-only mode and model selection row above the plan prompt. */
export function PlanComposerSelectorRow({
  agentSelectionAvailable,
  agentSelectionError,
  agents,
  canChangeMode,
  isAgentWorking,
  mode,
  models,
  modelsLoadFailed,
  modelsLoading,
  notice,
  onAgentChange,
  onModeChange,
  onModelChange,
  onOpenAgentSettings,
  onPickerChange,
  onRetryAgentSelection,
  onRetryModels,
  onTerminalAgentChange,
  picker,
  recoveryActive,
  selectedAgent,
  selectedModel,
  selectorRef,
  terminalAgent,
  terminalAgents = [],
}: PlanComposerSelectorRowProps): React.JSX.Element {
  // A Terminal agent needs no plan binding: it is a program started in the
  // worktree, not a mediated turn against the plan's repository. So the
  // selector is offered as soon as either kind of agent can be chosen.
  const agentSelectionOffered = agentSelectionAvailable || terminalAgents.length > 0;

  return (
    <div ref={selectorRef} className="flex h-9 shrink-0 items-center gap-2 px-3">
      <ModeToggle
        ariaLabel="Plan action"
        value={mode}
        items={MODES.map((entry) => ({ value: entry.mode, ...entry }))}
        onChange={onModeChange as (mode: ComposerMode) => void}
        disabled={!canChangeMode}
        className="w-[60px]"
      />

      {mode === 'brainstorm' && !isAgentWorking && agentSelectionOffered && (
        <HarnessModelPicker
          inventory={agentSelectionAvailable ? agents : []}
          harnessId={selectedAgent || null}
          modelId={selectedModel || null}
          models={models}
          modelsLoading={modelsLoading}
          modelsLoadFailed={modelsLoadFailed}
          terminalAgents={terminalAgents}
          terminalAgent={terminalAgent}
          onTerminalAgentChange={onTerminalAgentChange}
          picker={picker}
          onPickerChange={onPickerChange}
          onHarnessChange={onAgentChange}
          onModelChange={onModelChange}
          onRetryModels={onRetryModels}
          onOpenAgentSettings={onOpenAgentSettings}
        />
      )}
      {mode === 'brainstorm' && !isAgentWorking && !agentSelectionOffered && !agentSelectionError && (
        <LoadingIndicator
          label="Preparing plan AI"
          className="min-w-0 px-1 type-caption text-muted-foreground"
          labelClassName="truncate"
        />
      )}
      {mode === 'brainstorm' && !isAgentWorking && !agentSelectionAvailable && agentSelectionError && (
        <div className="flex min-w-0 items-center gap-1.5 px-1">
          <span role="alert" className="truncate type-caption text-muted-foreground" title={agentSelectionError}>
            {agentSelectionError}
          </span>
          <button
            type="button"
            onClick={onRetryAgentSelection}
            className="shrink-0 rounded-compact-control px-1.5 py-0.5 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
          >
            Try again
          </button>
        </div>
      )}
      {mode === 'brainstorm' && isAgentWorking && !recoveryActive && (
        <LoadingIndicator
          label={`${agents.find((item) => item.harnessId === selectedAgent)?.displayName ?? 'The agent'} is thinking`}
          className="min-w-0 flex-1 px-1 type-caption text-muted-foreground"
          labelClassName="truncate"
        />
      )}
      {notice && !recoveryActive && (
        <p className="ml-auto min-w-0 truncate pl-2 type-micro text-muted-foreground">{notice}</p>
      )}
    </div>
  );
}
