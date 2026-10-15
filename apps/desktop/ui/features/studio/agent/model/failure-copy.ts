/** Reviewed copy only. Backend text is never shown (see GENERIC_FAILURE_MESSAGE). */
export const CANVAS_COPY = {
  start: 'Canvas agent could not start. Try again.',
  timeout: 'The coding agent did not start in time. Try again.',
  active: 'An agent is already working on this canvas. Wait for it to finish.',
  unsupported: 'Canvas is not available for this agent yet. Choose another agent.',
  sync: 'Exec could not sync your canvas changes. Try again.',
  progress: 'Canvas progress could not start. Try again.',
  stoppedEarly: 'Stopped before the agent started.',
  undo: 'Run could not be undone. Try again.',
  unconfirmed: 'Exec could not confirm what changed on the canvas.',
  closing: "Exec couldn't stop the agent. Try again.",
} as const;

/** Copy for a failed start, keyed by native error code; unknown codes use the generic start copy. */
export function startFailureCopy(code: string | null): string {
  if (code === 'canvas_session_active') return CANVAS_COPY.active;
  if (code === 'unsupported_capability') return CANVAS_COPY.unsupported;
  if (code === 'host_unresponsive') return CANVAS_COPY.timeout;
  return CANVAS_COPY.start;
}

export const runFailureCopy = (agentLabel: string): string =>
  `${agentLabel.trim() || 'The agent'} could not finish. Try again.`;
