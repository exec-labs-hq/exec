import { Icon } from '@astryxdesign/core/Icon';
import { LoadingIndicator } from '../shared/LoadingIndicator.js';
import type {
  HarnessInventoryItem,
  HarnessModel,
} from '../../../../packages/core/src/harness-host/protocol.js';
import { ChevronDownGlyph } from '../shared/icons.js';
import { HarnessIcon } from './HarnessIcon.js';

export type HarnessModelPickerKind = 'harness' | 'model';

/** The one coding-agent and model selector used by every prompt surface. */
export function HarnessModelPicker({
  inventory,
  harnessId,
  modelId,
  models,
  modelsLoading,
  modelsLoadFailed = false,
  inventoryLoading = false,
  picker,
  onPickerChange,
  onHarnessChange,
  onModelChange,
  onRetryModels,
  onOpenAgentSettings,
}: {
  inventory: HarnessInventoryItem[];
  harnessId: string | null;
  modelId: string | null;
  models: HarnessModel[];
  modelsLoading: boolean;
  modelsLoadFailed?: boolean;
  /**
   * The agent list has not settled yet. Until it does, this says so rather
   * than telling someone who has agents to go connect one.
   */
  inventoryLoading?: boolean;
  picker: HarnessModelPickerKind | null;
  onPickerChange: (picker: HarnessModelPickerKind | null) => void;
  onHarnessChange: (harnessId: string) => void;
  onModelChange: (modelId: string) => void;
  onRetryModels?: () => void;
  onOpenAgentSettings: () => void;
}): React.JSX.Element {
  const harness = inventory.find((item) => item.harnessId === harnessId) ?? null;
  const modelSelectionAvailable = harness !== null
    && harness.capabilities.modelSelection !== 'none'
    && harness.capabilities.modelSelection !== 'native_default_only';
  const selectedModelLabel = models.find((model) => model.id === modelId)?.displayName
    ?? (modelId || (modelsLoading ? 'Loading models' : 'Choose model'));
  const modelButtonLoading = modelsLoading && models.length === 0;
  const modelsForMenu = models.length > 0
    ? models
    : modelId
      ? [{ id: modelId, displayName: selectedModelLabel, isDefault: true }]
      : [];

  return (
    <>
      <div className="relative">
        <button
          type="button"
          onClick={() => {
            // Nothing to open or to fix while the answer is still on its way.
            if (inventoryLoading && inventory.length === 0) return;
            if (inventory.length === 0) {
              onOpenAgentSettings();
              return;
            }
            onPickerChange(picker === 'harness' ? null : 'harness');
          }}
          className="flex h-6 max-w-[144px] items-center gap-1 rounded-sm px-1.5 type-caption text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
          aria-haspopup="listbox"
          aria-expanded={picker === 'harness'}
          aria-label={harness ? `Selected agent: ${harness.displayName}` : 'Choose coding agent'}
          title={harness?.displayName ?? 'Choose coding agent'}
        >
          {harness
            ? <><HarnessIcon harnessId={harness.harnessId} label="" /><span className="truncate">{harness.displayName}</span></>
            : inventoryLoading
              ? <LoadingIndicator label="Loading agents" labelClassName="truncate" />
              : <span className="truncate">{agentButtonLabel(inventory.length)}</span>}
          <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
        </button>
        {picker === 'harness' && (
          <div role="listbox" aria-label="Choose coding agent" className="absolute bottom-[calc(100%+6px)] left-0 z-40 max-h-52 w-60 overflow-y-auto rounded-card border border-border-strong bg-card p-1">
            {inventory.map((item) => (
              <button
                key={item.harnessId}
                type="button"
                role="option"
                aria-selected={item.harnessId === harnessId}
                onClick={() => {
                  onHarnessChange(item.harnessId);
                  onPickerChange(null);
                }}
                className={'flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left type-caption transition-colors duration-(--duration-fast) hover:bg-muted ' + (item.harnessId === harnessId ? 'bg-muted text-foreground' : 'text-foreground')}
              >
                <HarnessIcon harnessId={item.harnessId} label="" />
                <span className="min-w-0 flex-1 truncate">{item.displayName}</span>
                {item.harnessId === harnessId && <span className="text-[11px] text-muted-foreground">Selected</span>}
              </button>
            ))}
            <div className="mt-1 border-t border-border px-1 pt-1">
              <button
                type="button"
                onClick={() => {
                  onPickerChange(null);
                  onOpenAgentSettings();
                }}
                className="flex w-full rounded-sm px-2 py-1.5 text-left type-caption text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
              >
                Manage agents
              </button>
            </div>
          </div>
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
            {modelButtonLoading ? (
              <LoadingIndicator size="sm" label="Loading models" labelClassName="truncate" />
            ) : (
              <span className="truncate">{selectedModelLabel}</span>
            )}
            <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
          </button>
          {picker === 'model' && (
            <div role="listbox" aria-label="Choose model" className="absolute bottom-[calc(100%+6px)] left-0 z-40 max-h-52 w-60 overflow-y-auto rounded-card border border-border-strong bg-card p-1">
              {modelsForMenu.map((model) => (
                <button
                  key={model.id}
                  type="button"
                  role="option"
                  aria-selected={model.id === modelId}
                  onClick={() => {
                    onModelChange(model.id);
                    onPickerChange(null);
                  }}
                  className={'flex h-7 w-full items-center rounded-sm px-2 text-left type-caption transition-colors duration-(--duration-fast) hover:bg-muted ' + (model.id === modelId ? 'bg-muted text-foreground' : 'text-foreground')}
                >
                  <span className="min-w-0 flex-1 truncate">{model.displayName}</span>
                  {model.id === modelId && <span className="text-[11px] text-muted-foreground">Selected</span>}
                </button>
              ))}
              {modelsLoading && modelsForMenu.length === 0 && (
                <LoadingIndicator label="Loading models" className="h-8 px-2 type-caption text-muted-foreground" />
              )}
              {!modelsLoading && modelsForMenu.length === 0 && onRetryModels && (
                <button
                  type="button"
                  onClick={onRetryModels}
                  className="flex h-8 w-full items-center rounded-sm px-2 text-left type-caption text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                >
                  Retry models
                </button>
              )}
              {modelsLoadFailed && modelsForMenu.length > 0 && onRetryModels && (
                <div className="mt-1 border-t border-border px-1 pt-1">
                  <button
                    type="button"
                    onClick={onRetryModels}
                    className="flex w-full rounded-sm px-2 py-1.5 text-left type-caption text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
                  >
                    Retry models
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {harness?.tier === 'B' && (
        <span
          className="type-hint normal-case tracking-normal text-muted-foreground"
          title="Compatibility mode: this agent has a reduced native integration."
        >
          Compatibility mode
        </span>
      )}
    </>
  );
}

/**
 * What the agent button says when no agent is selected.
 *
 * "Connect an agent" is a claim about this person's setup, so it is only made
 * once the list has settled and is genuinely empty.
 */
function agentButtonLabel(available: number): string {
  if (available > 0) return 'Choose agent';
  return 'Connect an agent';
}
