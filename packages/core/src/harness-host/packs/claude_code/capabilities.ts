/** Claude Agent SDK capabilities exposed faithfully through Exec. */

import type { HarnessCapabilities } from '../../protocol.js';

/**
 * The Agent SDK is the structured Claude integration, not the interactive
 * terminal. Exec fixes a model when a conversation is created to keep durable
 * provenance clear, even though the SDK itself can change models mid-session.
 */
export const CLAUDE_CODE_CAPABILITIES: HarnessCapabilities = {
  planEnforcement: 'approval_gate',
  authentication: 'api_key',
  modelSelection: 'new_session',
  commandDiscovery: 'dynamic',
  executableCommands: true,
  approvals: 'native_interactive',
  persistentSessions: true,
  interrupt: true,
  questions: false,
  pluginsOrExtensions: true,
  terminalAssistantContract: 'required',
  // Claude Agent SDK query streaming uses internal session UUIDs and does not
  // expose a transcript replay API or deterministic per-turn session file on disk.
  // Turn faults are contained safely by the universal Brief #1 fallback.
  nativeReconciliation: 'none',
};
