import type {
  HarnessInventoryItem,
  HarnessModel,
} from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';

export type HarnessModelPickerKind = 'harness' | 'model';

/** The stable selector contract shared by all prompt surfaces. */
export interface HarnessModelPickerProps {
  inventory: HarnessInventoryItem[];
  harnessId: string | null;
  modelId: string | null;
  models: HarnessModel[];
  modelsLoading: boolean;
  modelsLoadError?: string | null;
  modelsLoadFailed?: boolean;
  inventoryLoading?: boolean;
  terminalAgents?: readonly TerminalPromptAgent[];
  terminalAgent?: TerminalPromptAgent | null;
  onTerminalAgentChange?: (agent: TerminalPromptAgent) => void;
  picker: HarnessModelPickerKind | null;
  onPickerChange: (picker: HarnessModelPickerKind | null) => void;
  onHarnessChange: (harnessId: string) => void;
  onModelChange: (modelId: string) => void;
  onRetryModels?: () => void;
  onOpenAgentSettings: () => void;
  /** Icon-only triggers; the full text moves into a tooltip (contracts 4.7). */
  compact?: boolean;
  /** Personal bot changes wait for the native binding instead of forking the chat. */
  nativeDefault?: boolean;
  disabled?: boolean;
}

/** A setup prompt is accurate only after the agent catalog has settled. */
export function agentButtonLabel(available: number): string {
  return available > 0 ? 'Choose agent' : 'Connect an agent';
}
