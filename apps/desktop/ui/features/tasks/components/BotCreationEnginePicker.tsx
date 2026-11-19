import { useEffect, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph } from '../../../components/icons/index.js';
import type { AvailableHarness } from '../../../entities/harness/model/inventory.js';
import { HarnessIcon } from '../../agents/public.js';
import { HarnessPickerPanel, ModelPickerPanel, ModelTriggerContent } from '../../conversations/model-picker-public.js';
import { useBotCreationModels } from '../runtime/useBotCreationModels.js';
import { useStagedModelEffort } from '../runtime/useBotEffortDraft.js';
import type { BotCreationEffort } from '../runtime/usePersonalBotCreation.js';
import { BotEnginePopover } from './BotEnginePopover.js';
import { BotEffortControl } from './BotEffortControl.js';

export interface BotCreationAgent { harnessId: string; modelId: string | null }
export interface BotCreationEnginePickerProps {
  accountId: string | null;
  scopeId: string | null;
  inventory: readonly AvailableHarness[];
  value: BotCreationAgent | null;
  disabled?: boolean;
  onChange: (agent: BotCreationAgent) => void;
  onReadyChange?: (ready: boolean, preference: BotCreationEffort | null) => void;
}
const DEFAULT_MODEL = '';
const menuStyle = { maxHeight: 216 };

/** Compact prompt-style controls retain the shared selectors' dialog-aware layers. */
export function BotCreationEnginePicker({ accountId, scopeId, inventory, value, disabled = false, onChange, onReadyChange }: BotCreationEnginePickerProps): React.JSX.Element {
  const [open, setOpen] = useState<'agent' | 'model' | 'effort' | null>(null);
  const selected = inventory.find(item => item.harnessId === value?.harnessId) ?? null;
  const catalog = useBotCreationModels(accountId, scopeId, selected);
  // Null delegates to the agent's configured default, which need not be the first catalog entry.
  const selectedModel = value?.modelId ?? DEFAULT_MODEL;
  const validModel = value?.modelId == null || catalog.models.some(model => model.id === value.modelId);
  const ready = Boolean(accountId && scopeId && selected && !catalog.loading && !catalog.error && validModel);
  const agentLabel = selected ? selected.displayName || selected.harnessId : 'Choose an agent';
  const selectedEntry = catalog.models.find(model => model.id === selectedModel);
  const effortOwner = accountId && scopeId && selected ? JSON.stringify([accountId, scopeId, selected.harnessId, selectedModel]) : null;
  const { efforts, effort, dirty, setEffort } = useStagedModelEffort(effortOwner, selectedEntry ?? null);
  const chosenEffort = ready && dirty ? effort : null;
  useEffect(() => {
    onReadyChange?.(ready, chosenEffort ? { modelId: selectedModel, effort: chosenEffort } : null);
  }, [onReadyChange, ready, selectedModel, chosenEffort]);
  const modelLabel = catalog.loading ? 'Loading models...' : !selected ? 'Choose a model'
    : selectedModel === DEFAULT_MODEL ? 'Default model' : selectedEntry?.displayName || selectedModel;
  const modelOptions = [{ id: DEFAULT_MODEL, displayName: 'Default model', isDefault: true },
    ...catalog.models.map(model => ({ id: model.id, displayName: model.displayName || model.id }))];
  const modelDisabled = disabled || !catalog.selectable || catalog.loading || catalog.error !== null || catalog.models.length === 0;
  const close = () => setOpen(null);
  const toggle = (kind: 'agent' | 'model' | 'effort', next: boolean) => setOpen(current => next ? kind : current === kind ? null : current);
  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label="Coding agent, model and effort" className="min-w-0 divide-y divide-border rounded-card border border-border bg-card/60">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2">
          <span className="type-caption font-medium text-foreground">Coding agent</span>
          <BotEnginePopover label={`Coding agent: ${agentLabel}`} open={open === 'agent'}
            onOpenChange={next => toggle('agent', next)} disabled={disabled || inventory.length === 0}
            content={<HarnessPickerPanel harnessId={value?.harnessId ?? null} inventory={inventory}
              style={menuStyle} onPickerChange={close} onHarnessChange={harnessId => {
                if (!disabled && harnessId !== value?.harnessId) onChange({ harnessId, modelId: null });
              }} />}>
            {selected && <HarnessIcon harnessId={selected.harnessId} label="" />}
            <span className="truncate">{agentLabel}</span>
            <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
          </BotEnginePopover>
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2">
          <span className="type-caption font-medium text-foreground">Model and effort</span>
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <BotEnginePopover label={`Model: ${modelLabel}`} open={open === 'model'}
              onOpenChange={next => toggle('model', next)} disabled={modelDisabled}
              content={<ModelPickerPanel effectiveModelId={selectedModel} modelsForMenu={modelOptions}
                modelsLoading={catalog.loading} style={menuStyle} onPickerChange={close}
                onModelChange={modelId => {
                  if (!modelDisabled && selected) onChange({ harnessId: selected.harnessId, modelId: modelId || null });
                }} />}>
              <ModelTriggerContent compact={false} label={modelLabel} efforts={[]} effort={null} effortLabel={null} />
            </BotEnginePopover>
            {selectedEntry && <BotEffortControl modelName={modelLabel} efforts={efforts} effort={effort}
              onEffortChange={setEffort} open={open === 'effort'} onOpenChange={next => toggle('effort', next)} disabled={modelDisabled} />}
          </div>
        </div>
      </div>
      {catalog.error ? <p role="alert" className="flex items-center gap-2 type-caption text-destructive">
        <span>{catalog.error}</span><button type="button" disabled={disabled} onClick={catalog.retry}
          className="rounded-sm px-1.5 py-0.5 font-medium text-primary outline-none interactive-surface focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">Retry</button>
      </p> : inventory.length === 0 ? <p className="type-caption text-muted-foreground">Connect a coding agent in Settings to create a bot.</p>
        : !validModel && !catalog.loading ? <p role="alert" className="type-caption text-destructive">Choose an available model for this bot.</p>
          : efforts.length > 1 && <p className="type-micro text-muted-foreground">Effort is saved for this model on this device.</p>}
    </div>
  );
}
