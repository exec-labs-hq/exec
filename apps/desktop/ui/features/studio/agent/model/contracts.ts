import type { TurnActivityLog, TurnDecision } from '../../../conversations/transcript/agent-turn/public.js';

export type CanvasAgentPhase =
  | 'starting' | 'reading' | 'designing' | 'generating' | 'placing'
  | 'waiting' | 'settling' | 'blocked';

export interface CanvasSelectionChip {
  nodeId: string;
  label: string;
  kind: 'frame' | 'image' | 'shape' | 'group' | 'text';
}

export interface CanvasAgentStart {
  projectId: string;
  tabId: string;
  threadId: string;
  instruction: string;
  harnessId: string;
  modelId: string;
  modelLabel?: string;
  agentLabel: string;
  effort?: string | null;
  imageModel: string | null;
  imageModelLabel?: string;
  selection: readonly CanvasSelectionChip[];
  placement?: { at: { x: number; y: number } };
}

export interface CanvasAgentRun {
  runId: string | null;
  projectId: string;
  tabId: string;
  threadId: string;
  title: string;
  phase: CanvasAgentPhase;
  activities: TurnActivityLog;
  decisions: TurnDecision[];
  generation: { done: number; total: number; model: string } | null;
  startedAt: number;
  recovery: { message: string; retryLabel: string; onRetry: () => void } | null;
}

export interface CanvasAgentResult {
  runId: string;
  projectId: string;
  tabId: string;
  status: 'completed' | 'failed' | 'stopped' | 'unchanged';
  undone: boolean;
  summary: { created: number; updated: number; deleted: number; images: string[] };
  activities: TurnActivityLog;
  message: string | null;
  completedAt: number;
  request: CanvasAgentStart;
}

export interface CanvasAgent {
  state: {
    run: CanvasAgentRun | null;
    results: Record<string, CanvasAgentResult>;
    notice: { tabId: string; projectId: string; threadId: string; message: string } | null;
  };
  start: (input: CanvasAgentStart) => boolean;
  stop: () => void;
  respond: (requestId: string, response: Record<string, unknown>) => Promise<void>;
  undoRun: (projectId: string, runId: string) => Promise<void>;
  reclaim: (tabId: string) => CanvasAgentStart | null;
  dismissNotice: () => void;
  settleForThreads: (threadIds: ReadonlySet<string>) => Promise<boolean>;
  settleForTab: (tabId: string) => Promise<boolean>;
}
