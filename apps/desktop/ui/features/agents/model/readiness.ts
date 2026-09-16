/**
 * Product-facing terminal-agent readiness copy.
 *
 * Native returns closed reason codes only. This module is the single mapping
 * from those codes to the language shown in Settings and terminal tabs.
 */
import type { AgentReadiness, AgentReason } from '../../../platform/tauri/terminal/catalog.js';

/** What the person can do about an unavailable terminal agent. */
export type AgentRecoveryKind =
  | 'none'
  | 'install'
  | 'choose_executable'
  | 'open_settings'
  | 'retry'
  | 'close';

export interface AgentStatusCopy {
  readonly label: string;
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

/** The full status for one terminal agent. */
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

function reasonCopy(
  agentName: string,
  reason: AgentReason,
): { sentence: string; recovery: AgentRecoveryKind } {
  switch (reason) {
    case 'not_found':
      return { sentence: `${agentName} is not installed on this computer.`, recovery: 'install' };
    case 'not_executable':
      return { sentence: `The file chosen for ${agentName} cannot be run.`, recovery: 'choose_executable' };
    case 'not_verified':
      return { sentence: `${agentName} is not finished being set up.`, recovery: 'open_settings' };
    case 'timed_out':
      return { sentence: `${agentName} did not respond.`, recovery: 'retry' };
    case 'non_zero_exit':
      return { sentence: `${agentName} could not be started.`, recovery: 'choose_executable' };
    case 'unsupported_platform':
      return { sentence: `${agentName} is not available on Windows yet.`, recovery: 'none' };
    case 'definition_unavailable':
      return { sentence: `${agentName} is no longer available.`, recovery: 'close' };
    case 'disabled':
      return { sentence: `${agentName} is turned off.`, recovery: 'open_settings' };
    case 'invalid':
      return { sentence: `${agentName} is not set up correctly.`, recovery: 'open_settings' };
    case 'internal':
      return { sentence: `Something went wrong with ${agentName}.`, recovery: 'retry' };
  }
}

/** Button text for a recovery, or null when there is no useful next action. */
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
