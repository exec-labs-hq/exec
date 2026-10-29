/** Pi capabilities, declared only where the documented RPC protocol supports them. */

import type { HarnessCapabilities } from '../../protocol.js';

/**
 * Pi has a structured RPC protocol with live native command discovery.
 *
 * Extension UI dialogs are intentionally not claimed in this first pack. The
 * adapter declines them immediately so an extension cannot leave a session
 * blocked behind a terminal-only prompt.
 */
export const PI_CAPABILITIES: HarnessCapabilities = {
  authentication: 'native_cli',
  modelSelection: 'new_session',
  commandDiscovery: 'dynamic',
  executableCommands: true,
  approvals: 'none',
  persistentSessions: true,
  interrupt: true,
  questions: false,
  pluginsOrExtensions: true,
  terminalAssistantContract: 'required',
  // Live Pi streaming mints dynamic ephemeral message IDs in memory rather than
  // stable vendor IDs matching on-disk logs. Replaying would create duplicate
  // ledger items and violate idempotency. Protected by Brief #1 fallback.
  nativeReconciliation: 'none',
  midTurnInput: 'steer',
};

/** The ephemeral RPC process launched solely to return a lesson answer. */
export const PI_TOOL_FREE_CAPABILITIES: HarnessCapabilities = {
  ...PI_CAPABILITIES,
  commandDiscovery: 'none',
  executableCommands: false,
  persistentSessions: false,
  pluginsOrExtensions: false,
  midTurnInput: 'none',
};
