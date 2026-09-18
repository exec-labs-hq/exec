export const TERMINAL_AGENT_ERROR_PREFIX = 'terminal_agent.';

/** Maps native terminal-agent reason codes without exposing arbitrary errors. */
export function terminalFailureReason(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') {
      if (code.startsWith(TERMINAL_AGENT_ERROR_PREFIX)) {
        return code.slice(TERMINAL_AGENT_ERROR_PREFIX.length);
      }
      if (code === 'terminal_not_found') {
        return 'terminal_closed';
      }
    }
  }
  return 'internal';
}
