/**
 * The one place a native readiness state becomes words a person reads.
 *
 * Design PRD: `planning/design-prd/2026-09-07-chat-and-terminal-agents.md`.
 * Technical PRD section 8 owns the table this implements.
 *
 * Two rules make this file worth existing:
 *
 * 1. **One mapping.** The `+` menu, Settings, and a failed terminal tab all
 *    describe the same failure with the same sentence. Left to themselves, three
 *    surfaces produce three vocabularies for one problem.
 * 2. **Exhaustive.** `reasonCopy` switches over the full reason union with no
 *    default branch, so adding a native reason code is a TypeScript error here
 *    until someone writes its copy. A new failure mode cannot ship as
 *    "Something went wrong".
 *
 * Copy rules that apply to every string below: no developer vocabulary
 * (`process`, `transport`, `argv`, `harness`, `managed`, `sidecar`), no raw
 * paths, no system error text, and a next action whenever one exists.
 */
import type { AgentReadiness, AgentReason } from '../shared/ipc.js';

/** What the person can do about it. The surface decides how to present it. */
export type AgentRecoveryKind =
  | 'none'
  | 'install'
  | 'choose_executable'
  | 'open_settings'
  | 'retry'
  | 'close';

export interface AgentStatusCopy {
  /** Compact factual label for a status pill. Never a verb. */
  readonly label: string;
  /** One sentence, already naming the agent. Empty when `ready`. */
  readonly sentence: string;
  readonly recovery: AgentRecoveryKind;
}

/** Short label for a readiness state, independent of its reason. */
export function readinessLabel(readiness: AgentReadiness): string {
  switch (readiness) {
    case 'ready':
      return 'Enabled';
    case 'not_installed':
      return 'Not installed';
    case 'needs_setup':
      return 'Needs setup';
    case 'needs_sign_in':
      return 'Needs sign-in';
    case 'unsupported_platform':
      return 'Unsupported on Windows';
    case 'error':
      return 'Unavailable';
  }
}

/**
 * The full status for one agent.
 *
 * `agentName` is interpolated rather than left generic because "Copilot is not
 * installed" is actionable and "This agent is not installed" is a shrug.
 */
export function agentStatusCopy(
  agentName: string,
  readiness: AgentReadiness,
  reason: AgentReason | null,
): AgentStatusCopy {
  if (readiness === 'ready') {
    return { label: 'Enabled', sentence: '', recovery: 'none' };
  }
  const label = readinessLabel(readiness);
  if (reason === null) {
    return { label, sentence: `${agentName} is unavailable.`, recovery: 'open_settings' };
  }
  const { sentence, recovery } = reasonCopy(agentName, reason);
  return { label, sentence, recovery };
}

/**
 * Exhaustive over `AgentReason`. Deliberately has no `default` branch.
 */
function reasonCopy(
  agentName: string,
  reason: AgentReason,
): { sentence: string; recovery: AgentRecoveryKind } {
  switch (reason) {
    case 'not_found':
      return {
        sentence: `${agentName} is not installed on this computer.`,
        recovery: 'install',
      };
    case 'not_executable':
      return {
        sentence: `The file chosen for ${agentName} cannot be run.`,
        recovery: 'choose_executable',
      };
    case 'not_verified':
      return {
        sentence: `${agentName} is not finished being set up.`,
        recovery: 'open_settings',
      };
    case 'timed_out':
      return { sentence: `${agentName} did not respond.`, recovery: 'retry' };
    case 'non_zero_exit':
      return {
        sentence: `${agentName} could not be started.`,
        recovery: 'choose_executable',
      };
    case 'unsupported_platform':
      return {
        sentence: `${agentName} is not available on Windows yet.`,
        recovery: 'none',
      };
    case 'definition_unavailable':
      return { sentence: `${agentName} is no longer available.`, recovery: 'close' };
    case 'disabled':
      return { sentence: `${agentName} is turned off.`, recovery: 'open_settings' };
    case 'invalid':
      return {
        sentence: `${agentName} is not set up correctly.`,
        recovery: 'open_settings',
      };
    case 'internal':
      return { sentence: `Something went wrong with ${agentName}.`, recovery: 'retry' };
  }
}

/** Button text for a recovery, or `null` when there is nothing useful to offer. */
export function recoveryLabel(recovery: AgentRecoveryKind): string | null {
  switch (recovery) {
    case 'none':
      return null;
    case 'install':
      return 'Install';
    case 'choose_executable':
      return 'Choose executable';
    case 'open_settings':
      return 'Manage agents';
    case 'retry':
      return 'Try again';
    case 'close':
      return 'Close';
  }
}
