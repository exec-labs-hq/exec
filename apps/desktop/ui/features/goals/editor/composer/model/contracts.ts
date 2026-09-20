import type {
  HarnessInventoryItem,
  HarnessModel,
} from '../../../../../../../../packages/core/src/harness-host/protocol.js';

import type { TerminalPromptAgent } from '../../../../terminal/public.js';
import type { PromptAttachment } from '../../../../conversations/composer/attachments/public.js';

export type ComposerMode = 'comment' | 'brainstorm';

export interface BrainstormRecovery {
  kind: 'stop-failed';
  message: string;
  retryLabel: string;
  onRetry: () => void;
  onKeepAgentText: null;
}

export interface PlanComposerProps {
  mode: ComposerMode;
  onModeChange: (mode: ComposerMode) => void;
  value: string;
  onValueChange: (next: string) => void;
  anchor: { section: string; text: string } | null;
  onClearAnchor: () => void;
  agents: HarnessInventoryItem[];
  agentSelectionAvailable: boolean;
  agentSelectionPreparing: boolean;
  agentSelectionError: string | null;
  onRetryAgentSelection: () => void;
  selectedAgent: string;
  onAgentChange: (harnessId: string) => void;
  models: HarnessModel[];
  modelsLoading: boolean;
  modelsLoadFailed: boolean;
  onRetryModels: () => void;
  selectedModel: string;
  onModelChange: (modelId: string) => void;
  terminalAgents?: readonly TerminalPromptAgent[];
  terminalAgent?: TerminalPromptAgent | null;
  onTerminalAgentChange?: (agent: TerminalPromptAgent) => void;
  isAgentWorking: boolean;
  recovery: BrainstormRecovery | null;
  notice: string | null;
  canSubmit: boolean;
  submitTooltip?: string;
  onSubmit: () => void;
  onStop: () => void;
  onOpenAgentSettings: () => void;
  attachments?: PromptAttachment[];
  onAddAttachments?: (paths: string[]) => void;
  onRemoveAttachment?: (id: string) => void;
  dragOver?: boolean;
  onDragOverChange?: (over: boolean) => void;
}
