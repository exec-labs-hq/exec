import type { LeaveDecision } from '../../../../components/navigation-guard/public.js';

export type BrainstormPhase = 'idle' | 'running' | 'recovering';

export interface PendingBrainstormStart {
  cancelled: 'stopped' | 'abandoned' | null;
}

export interface BrainstormRecovery {
  kind: 'stop-failed';
  message: string;
  retryLabel: string;
  onRetry: () => void;
  onKeepAgentText: null;
}

export interface BrainstormResult {
  activity: string | null;
  proposal: { body: string; baseDigest: string } | null;
}

export interface PlanBrainstorm {
  isWorking: boolean;
  notice: string | null;
  recovery: BrainstormRecovery | null;
  clearNotice: () => void;
  run: (
    prompt: string,
    anchorSection: string | null,
    onAdmitted: () => void,
  ) => Promise<BrainstormResult | null>;
  stop: () => Promise<void>;
  requestLeave: () => Promise<LeaveDecision>;
}
