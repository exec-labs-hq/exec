import type { CompanionChoice, CompanionModel } from '../../../platform/tauri/companion.js';
import { useOptimisticValue } from '../runtime/useOptimisticValue.js';
import { EffortPanel, HarnessPickerPanel, ModelPickerPanel } from '../../conversations/model-picker-public.js';

/** The tallest a list may grow before it scrolls, as in the prompt box, so the window never needs more. */
export const PANEL_MAX_HEIGHT = 280;
const capped = { maxHeight: PANEL_MAX_HEIGHT } as const;
const nothing = (): void => undefined;

export interface VoiceAgentMenuProps {
  agents: readonly CompanionChoice[];
  /** The agent doing the work now. */
  selectedId: string | null;
  onChoose: (id: string) => void;
}

/** The prompt box's own agent list, with Chat and Terminal sections and no "Manage agents" footer. */
export function VoiceAgentMenu({ agents, selectedId, onChoose }: VoiceAgentMenuProps): React.JSX.Element {
  const chat = agents
    .filter((agent) => !agent.id.startsWith('terminal:'))
    .map((agent) => ({ harnessId: agent.id, displayName: agent.name }));
  const terminal = agents
    .filter((agent) => agent.id.startsWith('terminal:'))
    .map((agent) => ({ id: agent.id, name: agent.name, icon: agent.id }));
  const selectedTerminalId = selectedId?.startsWith('terminal:') ? selectedId : null;
  return (
    <HarnessPickerPanel
      harnessId={selectedTerminalId ? null : selectedId}
      inventory={chat}
      terminalAgents={terminal}
      selectedTerminalId={selectedTerminalId}
      onHarnessChange={onChoose}
      onTerminalAgentChange={(agent) => onChoose(agent.id)}
      onPickerChange={nothing}
      style={capped}
    />
  );
}

/** The effort popover, or the list of models it leads on to. */
export type ModelMenuView = 'effort' | 'models';

export interface VoiceModelMenuProps {
  models: readonly CompanionModel[];
  /** The model doing the work now. */
  selectedId: string | null;
  /** The effort in use, one of the current model's. */
  effort: string | null;
  /** Which of the two views is showing. The caller keeps it, so it can swap them without a blink. */
  view: ModelMenuView;
  onViewChange: (view: ModelMenuView) => void;
  onChooseModel: (id: string) => void;
  onChooseEffort: (id: string) => void;
}

/**
 * The prompt box's own model picker: the effort popover first, whose heading leads on to the list of
 * models; a model with no effort ladder goes straight to the list. Picking is the caller's.
 */
export function VoiceModelMenu({ models, selectedId, effort, view, onViewChange, onChooseModel, onChooseEffort }: VoiceModelMenuProps): React.JSX.Element {
  const current = models.find((model) => model.id === selectedId);
  const efforts = current?.efforts ?? [];
  // The meter moves with the pointer at once, as in the prompt box, and a late answer to an earlier rung
  // never pulls it back mid-drag.
  const [shown, setShown] = useOptimisticValue(effort);
  if (view === 'effort' && current !== undefined && efforts.length > 0) {
    return (
      <EffortPanel
        efforts={efforts}
        effort={shown}
        onEffortChange={(id) => { setShown(id); onChooseEffort(id); }}
        modelName={current.name}
        {...(models.length > 1 ? { onOpenModels: () => onViewChange('models') } : {})}
      />
    );
  }
  return (
    <ModelPickerPanel
      effectiveModelId={selectedId}
      modelsForMenu={models.map((model) => ({ id: model.id, displayName: model.name, ...(model.isDefault ? { isDefault: true } : {}) }))}
      modelsLoading={false}
      onModelChange={onChooseModel}
      onPickerChange={nothing}
      {...(efforts.length > 0 ? { onBack: () => onViewChange('effort') } : {})}
      style={capped}
    />
  );
}
