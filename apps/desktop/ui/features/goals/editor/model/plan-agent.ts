import type {
  HarnessInventoryItem,
  HarnessModel,
} from '../../../../../../../packages/core/src/harness-host/protocol.js';

/** What the plan-owned agent is doing locally. Durable review work is not local activity. */
export type AIActivity = 'idle' | 'fixing' | 'applying';

/** A complete agent-authored draft that remains mediated until the person applies it. */
export interface AIProposal {
  body: string;
  baseDigest: string;
  harnessId: string;
  modelId: string;
}

export interface PlanAgent {
  agents: HarnessInventoryItem[];
  models: HarnessModel[];
  modelsLoading: boolean;
  modelsLoadFailed: boolean;
  retryModels: () => void;
  selectedAgent: string;
  setSelectedAgent: (harnessId: string) => void;
  selectedModel: string;
  setSelectedModel: (modelId: string) => void;
  activity: AIActivity;
  busy: boolean;
  proposal: AIProposal | null;
  presentProposal: (body: string, baseDigest: string) => void;
  discardProposal: () => void;
  applyProposal: () => Promise<void>;
  fixWithAI: (commentId?: string) => Promise<void>;
}
