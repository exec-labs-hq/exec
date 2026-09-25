import type { RefObject } from 'react';

import { ModeToggle, type ModeToggleItem } from '../../../../components/ModeToggle.js';
import type { HarnessInventoryItem, HarnessModel } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { HarnessModelPicker } from './HarnessModelPicker.js';
import { PromptDestinationPicker } from './PromptDestinationPicker.js';
import type { PromptDestinationOptions } from '../model/prompt-destination.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import type { HomeWorkMode, RepositoryOption } from '../model/contracts.js';
import { ComposerContextChips } from './ComposerContextChips.js';
import { ComposerRepositoryPicker } from './ComposerRepositoryPicker.js';

type ComposerPicker = 'destination' | 'harness' | 'model' | 'repository' | null;

interface ComposerContextItem {
  id: string;
  label: string;
  detail: string;
}

interface ComposerSelectorRowProps {
  aimedTerminalAgent: TerminalPromptAgent | null;
  contextItems: readonly ComposerContextItem[];
  destination: PromptDestinationOptions | null;
  harnessId: string | null;
  homeWorkMode: HomeWorkMode;
  inventory: HarnessInventoryItem[];
  inventoryLoading: boolean;
  layout: 'home' | 'docked';
  models: HarnessModel[];
  modelsLoadFailed: boolean;
  modelsLoading: boolean;
  onContextCleared?: () => void;
  onDestinationOpeningChange: (opening: boolean) => void;
  onHarnessChange: (harnessId: string) => void;
  onModelChange: (modelId: string) => void;
  onOpenAgentSettings: () => void;
  onPickerChange: (picker: ComposerPicker) => void;
  onRemoveContextItem?: (id: string) => void;
  onRepositoryChange?: (repositoryId: string | null) => void;
  onRepositorySearchChange: (search: string) => void;
  onRetryModels: () => void;
  onTerminalAgentChange: (agent: TerminalPromptAgent) => void;
  onWorkModeChange: (mode: HomeWorkMode) => void;
  picker: ComposerPicker;
  repositoryOptions: readonly RepositoryOption[];
  repositorySearch: string;
  selectedModel: string | null;
  selectedRepository: RepositoryOption | null;
  selectedRepositoryId: string | null;
  selectorRef: RefObject<HTMLDivElement | null>;
  showRepositorySelector: boolean;
  showWorkModeSelector: boolean;
  terminalAgents: readonly TerminalPromptAgent[];
  workModes: ReadonlyArray<ModeToggleItem<HomeWorkMode>>;
}

/** View-only prompt selector row; state and every side effect remain in its caller. */
export function ComposerSelectorRow({
  aimedTerminalAgent,
  contextItems,
  destination,
  harnessId,
  homeWorkMode,
  inventory,
  inventoryLoading,
  layout,
  models,
  modelsLoadFailed,
  modelsLoading,
  onContextCleared,
  onDestinationOpeningChange,
  onHarnessChange,
  onModelChange,
  onOpenAgentSettings,
  onPickerChange,
  onRemoveContextItem,
  onRepositoryChange,
  onRepositorySearchChange,
  onRetryModels,
  onTerminalAgentChange,
  onWorkModeChange,
  picker,
  repositoryOptions,
  repositorySearch,
  selectedModel,
  selectedRepository,
  selectedRepositoryId,
  selectorRef,
  showRepositorySelector,
  showWorkModeSelector,
  terminalAgents,
  workModes,
}: ComposerSelectorRowProps) {
  return (
    <div
      ref={selectorRef}
      className={'flex w-full min-h-9 shrink-0 items-center gap-1 ' + (layout === 'home' ? 'flex-wrap py-1' : 'h-9 border-b border-border/70 px-3')}
    >
      {showRepositorySelector && (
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
      <HarnessModelPicker
        inventory={inventory}
        harnessId={harnessId}
        modelId={selectedModel}
        models={models}
        modelsLoading={modelsLoading}
        modelsLoadFailed={modelsLoadFailed}
        inventoryLoading={inventoryLoading}
        terminalAgents={terminalAgents}
        terminalAgent={aimedTerminalAgent}
        onTerminalAgentChange={onTerminalAgentChange}
        picker={picker === 'harness' || picker === 'model' ? picker : null}
        onPickerChange={onPickerChange}
        onHarnessChange={onHarnessChange}
        onModelChange={onModelChange}
        onRetryModels={onRetryModels}
        onOpenAgentSettings={onOpenAgentSettings}
      />
      {(destination || contextItems.length > 0) && (
        <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1 flex-wrap sm:flex-nowrap">
          {destination && (
            <PromptDestinationPicker
              options={destination}
              open={picker === 'destination'}
              onOpenChange={(open) => onPickerChange(open ? 'destination' : null)}
              onOpeningChange={onDestinationOpeningChange}
            />
          )}
          <ComposerContextChips
            contextItems={contextItems}
            onContextCleared={onContextCleared}
            onRemoveContextItem={onRemoveContextItem}
          />
        </div>
      )}
      {showWorkModeSelector && (
        <ModeToggle
          ariaLabel="Work mode"
          value={homeWorkMode}
          items={workModes}
          onChange={onWorkModeChange}
          className="ml-auto shrink-0 w-[90px]"
        />
      )}
    </div>
  );
}
