import { useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { SquareTerminal } from 'lucide-react';

import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import { HarnessIcon } from '../../../agents/public.js';
import { useRememberedHarnessModels } from '../runtime/harness-model-cache.js';
import { useModelEffort } from '../runtime/useModelEffort.js';
import { defaultModelEffort, modelEffortLabel, resolveEffectiveModel } from '../model/model-effort.js';
import { type HarnessModelPickerProps, agentButtonLabel } from '../model/harness-model-picker.js';
import { CompactTooltip } from './CompactTooltip.js';
import { ModelEffortSelector } from './ModelEffortSelector.js';
import { HarnessPickerMenu, ModelPickerMenu } from './HarnessModelPickerMenus.js';
import { ModelTriggerContent } from './ModelTriggerContent.js';

/** The one coding-agent and model selector used by every prompt surface. */
export function HarnessModelPicker({
  inventory,
  harnessId,
  modelId,
  models: liveModels,
  modelsLoading,
  modelsLoadError = null,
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
  compact = false,
  nativeDefault = false,
  disabled = false,
}: HarnessModelPickerProps): React.JSX.Element {
  const agentTrigger = useRef<HTMLButtonElement>(null);
  // Focus returns to the trigger only when the picker was driven from the keyboard. Refocusing after a
  // pointer pick made the browser draw its default focus ring around the trigger.
  const pointerDriven = useRef(false);
  const dismissAgentPicker = (): void => {
    onPickerChange(null);
    if (!pointerDriven.current) agentTrigger.current?.focus();
  };
  const [modelSubview, setModelSubview] = useState<'effort' | 'models'>('effort');
  const harness = terminalAgent ? null : inventory.find((item) => item.harnessId === harnessId) ?? null;
  const remembered = useRememberedHarnessModels(harnessId);
  const models = liveModels.length > 0 ? liveModels : remembered;
  const modelSelectionAvailable = harness !== null
    && harness.capabilities.modelSelection !== 'none'
    && harness.capabilities.modelSelection !== 'native_default_only';
  const nothingToOffer = inventory.length === 0 && terminalAgents.length === 0;
  const selectedAgentLabel = terminalAgent?.name ?? harness?.displayName ?? null;
  const effectiveModelId = nativeDefault && modelId === null ? '' : modelId
    ?? models.find((model) => model.isDefault)?.id
    ?? models[0]?.id
    ?? null;
  const selectedModel = resolveEffectiveModel(models, effectiveModelId);
  const selectedModelLabel = nativeDefault && effectiveModelId === '' ? 'Default model' : selectedModel?.displayName
    ?? (effectiveModelId || (modelsLoading ? 'Loading models' : 'Choose model'));
  const modelButtonLoading = modelsLoading && models.length === 0;
  const modelsForMenu = nativeDefault ? [{ id: '', displayName: 'Default model', isDefault: true },
    ...models.map(model => ({ ...model, isDefault: false }))] : models.length > 0
    ? models
    : effectiveModelId
      ? [{ id: effectiveModelId, displayName: selectedModelLabel, isDefault: true }]
      : [];
  const { efforts, effort, setEffort } = useModelEffort(
    modelSelectionAvailable ? selectedModel : null,
  );
  const currentEffortRung = efforts.find((r) => r.id === effort) ?? efforts[0];
  const currentEffortLabel = efforts.length > 0 && currentEffortRung ? modelEffortLabel(currentEffortRung.id) : null;
  const modelTip = `${selectedModelLabel}${currentEffortLabel ? `, ${currentEffortLabel} effort` : ''}`;

  return (
    <div className={`flex items-center ${compact ? 'gap-0.5' : 'gap-1'} min-w-0 shrink-0`}>
      <div className="relative min-w-0" onPointerDownCapture={() => { pointerDriven.current = true; }} onKeyDownCapture={() => { pointerDriven.current = false; }} onKeyDown={(event) => {
        if (picker !== 'harness' || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        dismissAgentPicker();
      }}>
        <CompactTooltip compact={compact} suppressed={picker === 'harness'} content={selectedAgentLabel ?? 'Choose coding agent'}>
          <button
            ref={agentTrigger}
            type="button"
            disabled={disabled}
            onClick={() => {
              if (inventoryLoading && nothingToOffer) return;
              if (nothingToOffer) {
                onOpenAgentSettings();
                return;
              }
              onPickerChange(picker === 'harness' ? null : 'harness');
            }}
            className="flex h-6 min-w-0 max-w-[144px] shrink items-center gap-1 rounded-sm px-1.5 type-caption text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-2 focus-visible:ring-ring/70 disabled:cursor-wait disabled:opacity-50"
            aria-haspopup="listbox"
            aria-expanded={picker === 'harness'}
            aria-label={selectedAgentLabel ? `Selected agent: ${selectedAgentLabel}${terminalAgent ? ' (terminal)' : ''}` : 'Choose coding agent'}
            title={compact ? undefined : selectedAgentLabel ?? 'Choose coding agent'}
          >
            {terminalAgent
              ? <><SquareTerminal aria-hidden="true" className="size-3.5 shrink-0 text-icon-muted" /><HarnessIcon harnessId={terminalAgent.icon} label="" />{!compact && <span className="truncate">{terminalAgent.name}</span>}</>
              : harness
                ? <><HarnessIcon harnessId={harness.harnessId} label="" />{!compact && <span className="truncate">{harness.displayName}</span>}</>
                : inventoryLoading
                  ? <LoadingIndicator label="Loading agents" labelClassName="truncate" />
                  : <span className="truncate">{agentButtonLabel(inventory.length + terminalAgents.length)}</span>}
            <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
          </button>
        </CompactTooltip>
        {picker === 'harness' && (
          <HarnessPickerMenu
            harnessId={harnessId}
            inventory={inventory}
            inventoryLoading={inventoryLoading}
            onHarnessChange={onHarnessChange}
            onOpenAgentSettings={onOpenAgentSettings}
            onPickerChange={dismissAgentPicker}
            onTerminalAgentChange={onTerminalAgentChange}
            selectedTerminalId={terminalAgent?.id}
            terminalAgents={terminalAgents}
          />
        )}
      </div>
      {modelSelectionAvailable ? (
        <div className="relative min-w-0">
          <CompactTooltip compact={compact} suppressed={picker === 'model'} content={modelTip}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                if (picker === 'model') {
                  onPickerChange(null);
                } else {
                  setModelSubview(efforts.length > 1 ? 'effort' : 'models');
                  onPickerChange('model');
                }
              }}
              className={
                'flex h-6 min-w-0 max-w-[220px] shrink items-center gap-1 rounded-sm px-1.5 type-caption transition-colors duration-(--duration-fast) disabled:cursor-wait disabled:opacity-50 ' +
                (picker === 'model'
                  ? 'bg-muted text-foreground'
                  : 'text-foreground interactive-surface')
              }
              aria-haspopup="dialog"
              aria-expanded={picker === 'model'}
              aria-label={`Selected model: ${selectedModelLabel}${currentEffortLabel ? `, effort: ${currentEffortLabel}` : ''}`}
            >
              {modelButtonLoading ? (
                <LoadingIndicator size="sm" label="Loading models" labelClassName="truncate" />
              ) : (
                <ModelTriggerContent compact={compact} label={selectedModelLabel} effortLabel={currentEffortLabel} efforts={efforts} effort={effort} />
              )}
            </button>
          </CompactTooltip>
          {picker === 'model' && (
            modelSubview === 'effort' && efforts.length > 1 ? (
              <ModelEffortSelector
                efforts={efforts}
                effort={effort}
                onEffortChange={setEffort}
                modelName={selectedModelLabel}
                defaultEffort={defaultModelEffort(selectedModel)}
                open={true}
                onOpenChange={(open) => { if (!open) onPickerChange(null); }}
                onOpenModels={() => setModelSubview('models')}
              />
            ) : (
              <ModelPickerMenu
                effectiveModelId={effectiveModelId}
                modelsForMenu={modelsForMenu}
                modelsLoadError={modelsLoadError}
                modelsLoadFailed={modelsLoadFailed}
                modelsLoading={modelsLoading}
                onModelChange={(newModelId) => {
                  onModelChange(newModelId);
                  if (efforts.length > 1) setModelSubview('effort');
                }}
                onPickerChange={onPickerChange}
                onRetryModels={onRetryModels}
                onBack={efforts.length > 1 ? () => setModelSubview('effort') : undefined}
              />
            )
          )}
        </div>
      ) : terminalAgent !== null ? (
        <div className="relative min-w-0">
          <button
            type="button"
            disabled
            className="interactive-surface flex h-6 min-w-0 max-w-[220px] shrink items-center gap-1 rounded-sm px-1.5 type-caption text-muted-foreground opacity-80 cursor-default"
            aria-label="Terminal agent uses default model"
            title="Terminal agents manage their own model"
          >
            <span className="truncate font-medium">Default model</span>
            <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
          </button>
        </div>
      ) : null}
      {!terminalAgent && harness?.tier === 'B' && (
        <span className="hidden md:inline-block max-w-[120px] truncate type-hint normal-case tracking-normal text-muted-foreground" title="Compatibility mode: this agent has a reduced native integration.">
          Compatibility mode
        </span>
      )}
    </div>
  );
}
