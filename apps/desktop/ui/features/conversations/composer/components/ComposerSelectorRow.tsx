import type { RefObject } from 'react';

import { ModeToggle, type ModeToggleItem } from '../../../../components/ModeToggle.js';
import type { HarnessInventoryItem, HarnessModel } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { HarnessModelPicker } from './HarnessModelPicker.js';
import { PromptDestinationPicker } from './PromptDestinationPicker.js';
import type { PromptDestinationOptions } from '../model/prompt-destination.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import type { HomeWorkMode, RepositoryOption } from '../model/contracts.js';
import { useCompactRow } from '../hooks/useCompactRow.js';
import type { ComposerSelectorAccessory } from '../model/composer-ports.js';
import { LocalHostSelector } from '../../../home/public.js';
import { isRemoteHostId } from '../../../../entities/ssh-host/public.js';
import { HostStatusBadge } from '../../../hosts/public.js';
import { ComposerRepositoryPicker } from './ComposerRepositoryPicker.js';
import { ComposerSwarmChip } from './ComposerSwarmChip.js';

type ComposerPicker = 'accessory' | 'destination' | 'harness' | 'model' | 'repository' | null;

interface ComposerSelectorRowProps {
  aimedTerminalAgent: TerminalPromptAgent | null;
  destination: PromptDestinationOptions | null;
  harnessId: string | null;
  homeWorkMode: HomeWorkMode;
  inventory: HarnessInventoryItem[];
  inventoryLoading: boolean;
  engineChangeDisabled?: boolean;
  nativeDefault?: boolean;
  layout: 'home' | 'docked';
  models: HarnessModel[];
  modelsLoadError: string | null;
  modelsLoadFailed: boolean;
  modelsLoading: boolean;
  onDestinationOpeningChange: (opening: boolean) => void;
  /** Present while Swarm is on for this chat; turns it off. */
  onDisableSwarm?: (() => void) | undefined;
  swarmDisabledReason?: string | null;
  onHarnessChange: (harnessId: string) => void;
  onModelChange: (modelId: string) => void;
  onOpenAgentSettings: () => void;
  onPickerChange: (picker: ComposerPicker) => void;
  onRepositoryChange?: (repositoryId: string | null) => void;
  onRepositorySearchChange: (search: string) => void;
  onRetryModels: () => void;
  onTerminalAgentChange: (agent: TerminalPromptAgent) => void;
  onWorkModeChange: (mode: HomeWorkMode) => void;
  picker: ComposerPicker;
  repositoryOptions: readonly RepositoryOption[];
  repositorySearch: string;
  selectedModel: string | null;
  selectorAccessory?: ComposerSelectorAccessory | null;
  workspaceSelector?: ComposerSelectorAccessory | undefined;
  selectedRepository: RepositoryOption | null;
  selectedRepositoryId: string | null;
  selectorRef: RefObject<HTMLDivElement | null>;
  showRepositorySelector: boolean;
  /** A bot keeps its own agent and model, so the engine picker is not offered. */
  hideEngine?: boolean;
  showWorkModeSelector: boolean;
  terminalAgents: readonly TerminalPromptAgent[];
  workModes: ReadonlyArray<ModeToggleItem<HomeWorkMode>>;
  pinnedHostId?: string | null;
  selectedHostId?: string;
  onHostChange?: (hostId: string) => void;
}

/** View-only prompt selector row; state and every side effect remain in its caller. */
export function ComposerSelectorRow({
  aimedTerminalAgent,
  destination,
  harnessId,
  homeWorkMode,
  inventory,
  inventoryLoading,
  engineChangeDisabled,
  nativeDefault,
  layout,
  models,
  modelsLoadError,
  modelsLoadFailed,
  modelsLoading,
  onDestinationOpeningChange,
  onDisableSwarm,
  swarmDisabledReason,
  onHarnessChange,
  onModelChange,
  onOpenAgentSettings,
  onPickerChange,
  onRepositoryChange,
  onRepositorySearchChange,
  onRetryModels,
  onTerminalAgentChange,
  onWorkModeChange,
  picker,
  repositoryOptions,
  repositorySearch,
  selectedModel,
  selectorAccessory,
  workspaceSelector,
  selectedRepository,
  selectedRepositoryId,
  selectorRef,
  showRepositorySelector,
  hideEngine = false,
  showWorkModeSelector,
  terminalAgents,
  workModes,
  pinnedHostId = null,
  selectedHostId,
  onHostChange,
}: ComposerSelectorRowProps) {
  const compact = useCompactRow(selectorRef);
  return (
    <div
      ref={selectorRef}
      className={`flex w-full h-9 shrink-0 items-center min-w-0 ${compact ? 'gap-0.5' : 'gap-1.5'} ${layout === 'home' ? 'py-1' : 'border-b border-border/70 px-3'}`}
    >
      {layout === 'home' && <LocalHostSelector selectedHostId={selectedHostId} onSelectHost={onHostChange} />}
      {layout !== 'home' && isRemoteHostId(pinnedHostId) && <HostStatusBadge hostId={pinnedHostId} />}
      {workspaceSelector?.({ open: picker === 'repository', onOpenChange: (open) => onPickerChange(open ? 'repository' : null), compact })}
      {!workspaceSelector && showRepositorySelector && (
        <ComposerRepositoryPicker
          onOpenChange={(open) => onPickerChange(open ? 'repository' : null)}
          onRepositoryChange={onRepositoryChange}
          onSearchChange={onRepositorySearchChange}
          open={picker === 'repository'}
          repositories={repositoryOptions}
          repositorySearch={repositorySearch}
          selectedRepository={selectedRepository}
          selectedRepositoryId={selectedRepositoryId}
        />
      )}
      {!hideEngine && <HarnessModelPicker
        inventory={inventory}
        harnessId={harnessId}
        modelId={selectedModel}
        models={models}
        modelsLoadError={modelsLoadError}
        modelsLoadFailed={modelsLoadFailed}
        modelsLoading={modelsLoading}
        inventoryLoading={inventoryLoading}
        disabled={engineChangeDisabled}
        nativeDefault={nativeDefault}
        terminalAgents={terminalAgents}
        terminalAgent={aimedTerminalAgent}
        onTerminalAgentChange={onTerminalAgentChange}
        picker={picker === 'harness' || picker === 'model' ? picker : null}
        onPickerChange={onPickerChange}
        onHarnessChange={onHarnessChange}
        onModelChange={onModelChange}
        onRetryModels={onRetryModels}
        onOpenAgentSettings={onOpenAgentSettings}
        compact={compact}
      />}
      {selectorAccessory?.({ open: picker === 'accessory', onOpenChange: (open) => onPickerChange(open ? 'accessory' : null), compact })}
      {(destination || showWorkModeSelector || onDisableSwarm) && (
        <div className="ml-auto flex min-w-0 shrink items-center gap-1">
          {onDisableSwarm && <ComposerSwarmChip onDisable={onDisableSwarm} disabledReason={swarmDisabledReason} />}
          {destination && (
            <div className="flex min-w-0 shrink items-center gap-1 flex-wrap sm:flex-nowrap">
              <PromptDestinationPicker
                options={destination}
                open={picker === 'destination'}
                onOpenChange={(open) => onPickerChange(open ? 'destination' : null)}
                onOpeningChange={onDestinationOpeningChange}
              />
            </div>
          )}
          {showWorkModeSelector && (
            <ModeToggle
              ariaLabel="Work mode"
              value={homeWorkMode}
              items={workModes}
              onChange={onWorkModeChange}
              className="shrink-0 w-[90px]"
            />
          )}
        </div>
      )}
    </div>
  );
}
