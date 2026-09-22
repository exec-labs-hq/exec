import type { WorkerDelegationEnvironment } from '../../adapter.js';

/**
 * Applied only to conversations whose child process received an Exec-issued
 * delegation capability. It distinguishes durable Exec workers from a coding
 * agent's provider-owned, short-lived sub-agents without disabling either.
 */
export const EXEC_MANAGED_DELEGATION_INSTRUCTIONS = [
  'This is an Exec Managed chat.',
  'An Exec worker is a separate Exec coding agent with its own durable conversation, lifecycle, and tab.',
  'Use Exec delegation commands only when they are available to this session. If a command is blocked, do not retry it. Continue only work that this chat can complete without that command.',
  'Worker updates are delivered into this conversation as Exec messages. Read those updates directly when they arrive.',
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
    'Your parent receives an explicit report when the command works, and Exec captures your final answer when it does not.',
    `When you finish, send a report when available: \`execctl delegate report ${self} --summary "<what you did and how you verified it>"\`.`,
    `If you are blocked on a decision only the parent can make, ask instead: \`execctl delegate ask ${self} --question "<question>"\`.`,
    'On long work, send a short report at meaningful milestones so the parent does not see you as quiet.',
    'If an Exec command is blocked, do not retry it. Finish with a clear final answer. Exec captures it when this worker settles.',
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
