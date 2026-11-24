/** Owner-scoped facts returned by the Console's Loop Run read operation. */
export interface LoopRunSnapshot {
  loop: {
    id: string; name: string; goal: string; schedulePaused: boolean;
    pauseSource: string | null; pauseReason: string | null;
  };
  run: {
    id: string; number: number; pursuitId: string;
    phase: 'queued' | 'preparing' | 'running' | 'needs_human' | 'settled';
    outcome: string | null; verdict: string | null; startedAtMs: number | null; endedAtMs: number | null;
    resumedBy: string | null;
  };
  pause: LoopRunPause | null;
  events: LoopRunEvent[];
  workspace: LoopRunWorkspace | null;
  resume: { allowed: boolean; refusal: string | null; messageRequired: boolean };
  /** The agent's recap, handoff note, or question, depending on the verdict. */
  summary: string | null;
  report: string | null;
}

export interface LoopRunPause {
  code: string; title: string; happened: string; issue: string; next: string;
  detail: string | null; occurredAtMs: number | null;
  awaitingInput: boolean; question: string | null;
}

export interface LoopRunEvent {
  atMs: number; kind: string; code: string | null; text: string;
}

export interface LoopRunWorkspace {
  threadId: string; branch: string; archived: boolean;
  /** Absent in older snapshots; never navigate without a bound conversation. */
  conversationId: string | null;
}

export interface LoopResumeReceipt {
  runId: string | null; admitted: boolean; reasonCode: string | null;
}

export interface LoopRunPageProps {
  loopId: string;
  runId: string;
  onBack: () => void;
  onOpenRun: (loopId: string, runId: string) => void;
  onOpenWorkspace: (threadId: string, conversationId: string) => void;
}

/** Refusal codes stay native authority; the renderer only supplies reviewed copy. */
export function resumeRefusal(reason: string | null): string {
  switch (reason) {
    case 'already_running': case 'loop_working': return 'The Loop is working.';
    case 'workspace_removed': return 'The work tree was removed. Use Run now to start fresh.';
    case 'too_close_to_next_time': return 'The next run is due in less than 10 minutes.';
    case 'agent_not_chosen': return 'Choose an agent for this Loop before resuming.';
    case 'loop_unavailable': return 'This Loop is unavailable.';
    case 'not_paused': return 'This Run is no longer paused.';
    default: return "Couldn't resume this Run. Try again.";
  }
}

export function answerProblem(answer: string, required: boolean): string | null {
  if (required && !answer.trim()) return 'Answer the question before resuming.';
  if (new TextEncoder().encode(answer.trim()).length > 4096) return 'Keep your answer within 4 KiB.';
  return null;
}
