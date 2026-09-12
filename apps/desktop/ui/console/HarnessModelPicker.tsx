import { Icon } from '@astryxdesign/core/Icon';
import { LoadingIndicator } from '../shared/LoadingIndicator.js';
import { PickerMenuSkeleton } from '../shared/skeletons/index.js';
import type {
  HarnessInventoryItem,
  HarnessModel,
} from '../../../../packages/core/src/harness-host/protocol.js';
import { ChevronDownGlyph } from '../shared/icons.js';
import { HarnessIcon } from './HarnessIcon.js';
import { ModelEffortSelector } from './ModelEffortSelector.js';
import { useModelEffort } from './model-effort-store.js';
import { useRememberedHarnessModels } from './harness-model-cache.js';
import type { TerminalPromptAgent } from './terminal-prompt.js';

export type HarnessModelPickerKind = 'harness' | 'model';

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
}: {
  inventory: HarnessInventoryItem[];
  harnessId: string | null;
  modelId: string | null;
  models: HarnessModel[];
  modelsLoading: boolean;
  modelsLoadFailed?: boolean;
  /**
   * Terminal agents this surface can send to, or empty where it cannot.
   *
   * A prompt reaches a Terminal agent by being typed into its terminal, so only
   * a surface with a terminal to type into offers them. Home and standalone
   * Tasks pass none, and the selector then looks exactly as it did.
   */
  terminalAgents?: readonly TerminalPromptAgent[];
  /**
   * The Terminal agent the prompt is aimed at, or null for a chat agent.
   *
   * Resolved by the caller rather than looked up here, because a prompt can be
   * aimed at a Terminal agent two ways - chosen in this control, or chosen as a
   * destination elsewhere in the composer - and both must name the same agent
   * in this button. Only the owner of both selections can answer that.
   */
  terminalAgent?: TerminalPromptAgent | null;
  onTerminalAgentChange?: (agent: TerminalPromptAgent) => void;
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
  const harness = terminalAgent ? null : inventory.find((item) => item.harnessId === harnessId) ?? null;
  // A surface with no worktree cannot read a catalog, so it falls back to the
  // one this agent reported last time. Done here rather than per composer, so
  // every prompt box names a model and shows its effort on the same terms.
  const remembered = useRememberedHarnessModels(harnessId);
  const models = liveModels.length > 0 ? liveModels : remembered;
  // A Terminal agent is a program with its own interface. It has no model for
  // this surface to choose, so the control is absent rather than empty.
  const modelSelectionAvailable = harness !== null
    && harness.capabilities.modelSelection !== 'none'
    && harness.capabilities.modelSelection !== 'native_default_only';
  // Sections are labelled only when there is more than one kind to tell apart.
  const showsSections = inventory.length > 0 && terminalAgents.length > 0;
  const nothingToOffer = inventory.length === 0 && terminalAgents.length === 0;
  const selectedAgentLabel = terminalAgent?.name ?? harness?.displayName ?? null;
  // With nothing explicitly chosen, the control names the model the agent would
  // use on its own rather than saying "Choose model". That is what the next send
  // will actually run, and it turns the control into something to switch from
  // instead of a blank someone has to fill in before they can start.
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
  // Read here rather than passed in, so every prompt surface that shows this
  // control shows the same effort for the same model without plumbing a
  // preference through three composers.
  // The ladder comes from the model the harness reported, so it is exactly as
  // long as that model's own list of rungs - four, five, six, or none at all.
  const { efforts, effort, setEffort } = useModelEffort(
    modelSelectionAvailable ? selectedModel : null,
  );

  return (
    <>
      <div className="relative">
        <button
          type="button"
          onClick={() => {
            // Nothing to open or to fix while the answer is still on its way.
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
          aria-label={selectedAgentLabel
            ? `Selected agent: ${selectedAgentLabel}`
            : 'Choose coding agent'}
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
          <div role="listbox" aria-label="Choose coding agent" className="absolute bottom-[calc(100%+6px)] left-0 z-40 max-h-52 w-60 overflow-y-auto rounded-card border border-border-strong bg-card p-1">
            {inventoryLoading && inventory.length === 0 && terminalAgents.length === 0 ? (
              <PickerMenuSkeleton count={3} />
            ) : (
              <>
                {showsSections && <SectionLabel>Chat</SectionLabel>}
                {inventory.map((item) => (
              <button
                key={item.harnessId}
                type="button"
                role="option"
                aria-selected={!terminalAgent && item.harnessId === harnessId}
                onClick={() => {
                  onHarnessChange(item.harnessId);
                  onPickerChange(null);
                }}
                className={'flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left type-caption transition-colors duration-(--duration-fast) hover:bg-muted ' + (!terminalAgent && item.harnessId === harnessId ? 'bg-muted text-foreground' : 'text-foreground')}
              >
                <HarnessIcon harnessId={item.harnessId} label="" />
                <span className="min-w-0 flex-1 truncate">{item.displayName}</span>
                {!terminalAgent && item.harnessId === harnessId && <span className="text-[11px] text-muted-foreground">Selected</span>}
              </button>
            ))}
            {showsSections && <SectionLabel>Terminal</SectionLabel>}
            {terminalAgents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                role="option"
                aria-selected={agent.id === terminalAgent?.id}
                onClick={() => {
                  onTerminalAgentChange?.(agent);
                  onPickerChange(null);
                }}
                className={'flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left type-caption transition-colors duration-(--duration-fast) hover:bg-muted ' + (agent.id === terminalAgent?.id ? 'bg-muted text-foreground' : 'text-foreground')}
              >
                <HarnessIcon harnessId={agent.icon} label="" />
                <span className="min-w-0 flex-1 truncate">{agent.name}</span>
                {agent.id === terminalAgent?.id && <span className="text-[11px] text-muted-foreground">Selected</span>}
              </button>
            ))}
              </>
            )}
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
                  aria-selected={model.id === effectiveModelId}
                  onClick={() => {
                    onModelChange(model.id);
                    onPickerChange(null);
                  }}
                  className={'flex h-7 w-full items-center rounded-sm px-2 text-left type-caption transition-colors duration-(--duration-fast) hover:bg-muted ' + (model.id === effectiveModelId ? 'bg-muted text-foreground' : 'text-foreground')}
                >
                  <span className="min-w-0 flex-1 truncate">{model.displayName}</span>
                  {model.id === effectiveModelId && <span className="text-[11px] text-muted-foreground">Selected</span>}
                </button>
              ))}
              {modelsLoading && modelsForMenu.length === 0 && (
                <PickerMenuSkeleton count={3} />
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
      {/* Effort belongs to the model, so it sits beside the model it applies to
          and disappears with it. */}
      <ModelEffortSelector efforts={efforts} effort={effort} onEffortChange={setEffort} />
      {!terminalAgent && harness?.tier === 'B' && (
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

/** A quiet label above a group of agents. Sentence case, never shouted. */
function SectionLabel({ children }: { children: string }): React.JSX.Element {
  return (
    <p className="px-2 pb-0.5 pt-1.5 type-hint normal-case tracking-normal text-muted-foreground">
      {children}
    </p>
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
