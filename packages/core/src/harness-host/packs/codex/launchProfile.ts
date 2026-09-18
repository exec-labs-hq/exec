/**
 * Applied only to conversations whose child process received an Exec-issued
 * delegation capability. It distinguishes durable Exec workers from a coding
 * agent's provider-owned, short-lived sub-agents without disabling either.
 */
export const EXEC_MANAGED_DELEGATION_INSTRUCTIONS = [
  'This is an Exec Managed chat.',
  'An Exec worker is a separate Exec coding agent with its own durable conversation, lifecycle, and tab.',
  'For a separate Exec coding agent, use `execctl delegate start --role <role> --task <task>` and coordinate it with `execctl delegate status` or `execctl delegate message --worker <id> --text <text>`.',
  'Native sub-agents are allowed for short-lived task splitting inside this coding agent. Exec shows their progress inside the parent conversation, not as worker tabs.',
].join('\n');

/** The unmodified documented entrypoint for the Codex app server. */
export const CODEX_APP_SERVER_ARGS = ['app-server'] as const;

export function managedDelegationInstructions(enabled: boolean): string | undefined {
  return enabled ? EXEC_MANAGED_DELEGATION_INSTRUCTIONS : undefined;
}

/** How the user prompt reaches the vendor: inside the spawn command, never stdin. */
export const CODEX_PROMPT_DELIVERY = 'in_command' as const;

/** How long Exec waits for `codex app-server` to become ready before failing. */
export const CODEX_READY_TIMEOUT_MS = 30_000;
