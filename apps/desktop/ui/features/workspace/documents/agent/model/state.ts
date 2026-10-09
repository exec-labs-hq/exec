import type { TurnDecision, TurnActivityLog } from '../../../../conversations/transcript/agent-turn/public.js';
import type { DocumentAgentStart } from './contracts.js';

export type DocumentAgentPhase = 'saving' | 'starting' | 'running' | 'waiting' | 'updating' | 'verifying' | 'settling' | 'blocked';
export type DocumentAgentOutcome = 'completed' | 'unchanged' | 'failed' | 'stopped';

export interface DocumentAgentRecovery {
  kind: 'stop-failed' | 'restore-failed';
  message: string;
  retryLabel: string;
  onRetry: () => void;
  onKeepAgentText: (() => void) | null;
}

export interface DocumentAgentRun {
  tabId: string;
  threadId: string;
  documentTitle: string;
  modelId: string;
  modelLabel?: string;
  phase: DocumentAgentPhase;
  agentLabel: string;
  startedAt: number;
  activities: TurnActivityLog;
  recovery: DocumentAgentRecovery | null;
  decisions: readonly TurnDecision[];
}

export interface DocumentAgentResult {
  tabId: string;
  threadId: string;
  documentTitle: string;
  status: DocumentAgentOutcome;
  message: string;
  completedAt: number;
  request: DocumentAgentStart;
  activities: TurnActivityLog;
}

export interface DocumentAgentState {
  run: DocumentAgentRun | null;
  notice: { tabId: string; message: string } | null;
  /** Only outcomes of documents still open in the workspace are retained. */
  results: Readonly<Record<string, DocumentAgentResult>>;
}

export const EMPTY_DOCUMENT_AGENT_STATE: DocumentAgentState = {
  run: null, notice: null, results: {},
};

export const canStopDocumentRun = (phase: DocumentAgentPhase): boolean =>
  phase !== 'settling' && phase !== 'blocked';
