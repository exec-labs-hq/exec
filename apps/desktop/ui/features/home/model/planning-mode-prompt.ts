const EXEC_PLANNING_INSTRUCTION = [
  'Use the exec-planning skill.',
  'This is an Exec Plan-mode session. Create and validate the Markdown plan folder before replying.',
  'Keep the chat response very brief. Do not modify product files, start reviews, or delegate work until the plan is approved.',
  '',
  'User request:',
].join('\n');

/**
 * Keeps the Home Plan-mode instruction separate from the visible user message.
 * The returned text is sent to the selected coding agent, while the original
 * request also establishes the native Goal/Run planning artifact boundary.
 */
export function planningModePrompt(request: string): string {
  return `${EXEC_PLANNING_INSTRUCTION}\n${request}`;
}
