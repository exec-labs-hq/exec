import type { WorkerDelegationEnvironment } from '../../adapter.js';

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

/**
 * Build the instructions for a worker chat.
 *
 * A worker's parent is a conversation, not a watcher: it does not read this
 * transcript. The only thing that reaches it is an explicit control message,
 * so the exact command is spelled out here with this worker's own identity
 * already filled in. An earlier build sent every delegated chat the
 * orchestrator text above, and finished workers were never heard from.
 */
export function workerDelegationInstructions(workerId: string, generation: number): string {
  const self = `--worker ${workerId} --generation ${generation}`;
  return [
    'This is an Exec worker chat, delegated by a parent Exec chat.',
    'Your parent does not read this conversation. It only receives explicit control messages, so finishing without sending one loses your result.',
    `When you finish, send exactly one report: \`execctl delegate report ${self} --summary "<what you did and how you verified it>"\`.`,
    `If you are blocked on a decision only the parent can make, ask instead: \`execctl delegate ask ${self} --question "<question>"\`.`,
    'On long work, send a short report at meaningful milestones so the parent does not see you as quiet.',
    'A message that begins with `[from parent chat]` came from your parent chat, not from the person.',
    'Do not start further Exec workers. Native sub-agents are allowed for short-lived task splitting inside this chat.',
  ].join('\n');
}

/** The unmodified documented entrypoint for the Codex app server. */
export const CODEX_APP_SERVER_ARGS = ['app-server'] as const;

/**
 * Choose the instructions this chat's role actually needs.
 *
 * A capability alone says only "this chat can talk to execd". It does not say
 * which end of the delegation it sits on, which is why the role is carried
 * explicitly on the environment.
 */
export function managedDelegationInstructions(
  delegation: WorkerDelegationEnvironment | undefined,
): string | undefined {
  if (!delegation) return undefined;
  if (!delegation.worker) return EXEC_MANAGED_DELEGATION_INSTRUCTIONS;
  return workerDelegationInstructions(delegation.worker.workerId, delegation.worker.generation);
}

/** How the user prompt reaches the vendor: inside the spawn command, never stdin. */
export const CODEX_PROMPT_DELIVERY = 'in_command' as const;

/** How long Exec waits for `codex app-server` to become ready before failing. */
export const CODEX_READY_TIMEOUT_MS = 30_000;
