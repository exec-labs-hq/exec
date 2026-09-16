import { Icon } from '@astryxdesign/core/Icon';

import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import { HarnessIcon } from '../../../agents/public.js';
import { useRememberedHarnessModels } from '../runtime/harness-model-cache.js';
import { useModelEffort } from '../runtime/useModelEffort.js';
import { type HarnessModelPickerProps, agentButtonLabel } from '../model/harness-model-picker.js';
import { ModelEffortSelector } from './ModelEffortSelector.js';
import { HarnessPickerMenu, ModelPickerMenu } from './HarnessModelPickerMenus.js';

/** The one coding-agent and model selector used by every prompt surface. */
export function HarnessModelPicker({
  inventory,
  harnessId,
  modelId,
  models: liveModels,
  modelsLoading,
  modelsLoadFailed = false,
  inventoryLoading = false,
  terminalAgents = [],
  terminalAgent = null,
  onTerminalAgentChange,
  picker,
  onPickerChange,
  onHarnessChange,
  onModelChange,
  onRetryModels,
  onOpenAgentSettings,
}: HarnessModelPickerProps): React.JSX.Element {
  const harness = terminalAgent ? null : inventory.find((item) => item.harnessId === harnessId) ?? null;
  const remembered = useRememberedHarnessModels(harnessId);
  const models = liveModels.length > 0 ? liveModels : remembered;
  const modelSelectionAvailable = harness !== null
    && harness.capabilities.modelSelection !== 'none'
    && harness.capabilities.modelSelection !== 'native_default_only';
  const nothingToOffer = inventory.length === 0 && terminalAgents.length === 0;
  const selectedAgentLabel = terminalAgent?.name ?? harness?.displayName ?? null;
  const effectiveModelId = modelId
    ?? models.find((model) => model.isDefault)?.id
    ?? models[0]?.id
    ?? null;
  const selectedModel = models.find((model) => model.id === effectiveModelId) ?? null;
  const selectedModelLabel = selectedModel?.displayName
    ?? (effectiveModelId || (modelsLoading ? 'Loading models' : 'Choose model'));
  const modelButtonLoading = modelsLoading && models.length === 0;
  const modelsForMenu = models.length > 0
    ? models
    : effectiveModelId
      ? [{ id: effectiveModelId, displayName: selectedModelLabel, isDefault: true }]
      : [];
  const { efforts, effort, setEffort } = useModelEffort(
    modelSelectionAvailable ? selectedModel : null,
  );

  return (
    <>
      <div className="relative">
        <button
          type="button"
          onClick={() => {
            if (inventoryLoading && nothingToOffer) return;
            if (nothingToOffer) {
              onOpenAgentSettings();
              return;
            }
            onPickerChange(picker === 'harness' ? null : 'harness');
          }}
          className="flex h-6 max-w-[144px] items-center gap-1 rounded-sm px-1.5 type-caption text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
          aria-haspopup="listbox"
          aria-expanded={picker === 'harness'}
          aria-label={selectedAgentLabel ? `Selected agent: ${selectedAgentLabel}` : 'Choose coding agent'}
          title={selectedAgentLabel ?? 'Choose coding agent'}
        >
          {terminalAgent
            ? <><HarnessIcon harnessId={terminalAgent.icon} label="" /><span className="truncate">{terminalAgent.name}</span></>
            : harness
              ? <><HarnessIcon harnessId={harness.harnessId} label="" /><span className="truncate">{harness.displayName}</span></>
              : inventoryLoading
                ? <LoadingIndicator label="Loading agents" labelClassName="truncate" />
                : <span className="truncate">{agentButtonLabel(inventory.length + terminalAgents.length)}</span>}
          <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
        </button>
        {picker === 'harness' && (
          <HarnessPickerMenu
            harnessId={harnessId}
            inventory={inventory}
            inventoryLoading={inventoryLoading}
            onHarnessChange={onHarnessChange}
            onOpenAgentSettings={onOpenAgentSettings}
            onPickerChange={onPickerChange}
            onTerminalAgentChange={onTerminalAgentChange}
            terminalAgent={terminalAgent}
            terminalAgents={terminalAgents}
          />
        )}
      </div>
      {modelSelectionAvailable && (
        <div className="relative">
          <button
            type="button"
            onClick={() => onPickerChange(picker === 'model' ? null : 'model')}
            className="flex h-6 max-w-[132px] items-center gap-1 rounded-sm px-1.5 text-[12px] text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
            aria-haspopup="listbox"
            aria-expanded={picker === 'model'}
            aria-label={`Selected model: ${selectedModelLabel}`}
          >
            {modelButtonLoading
              ? <LoadingIndicator size="sm" label="Loading models" labelClassName="truncate" />
              : <span className="truncate">{selectedModelLabel}</span>}
            <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
          </button>
          {picker === 'model' && (
            <ModelPickerMenu
              effectiveModelId={effectiveModelId}
              modelsForMenu={modelsForMenu}
              modelsLoadFailed={modelsLoadFailed}
              modelsLoading={modelsLoading}
              onModelChange={onModelChange}
              onPickerChange={onPickerChange}
              onRetryModels={onRetryModels}
            />
          )}
        </div>
      )}
      <ModelEffortSelector efforts={efforts} effort={effort} onEffortChange={setEffort} />
      {!terminalAgent && harness?.tier === 'B' && (
        <span className="type-hint normal-case tracking-normal text-muted-foreground" title="Compatibility mode: this agent has a reduced native integration.">
          Compatibility mode
        </span>
      )}
    </>
  );
}
