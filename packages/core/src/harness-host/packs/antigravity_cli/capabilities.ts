/** Antigravity CLI capabilities declared from its structured ACP v1 surface. */

import type { HarnessCapabilities } from '../../protocol.js';

export const ANTIGRAVITY_CLI_CAPABILITIES: HarnessCapabilities = {
  authentication: 'native_cli',
  modelSelection: 'in_session',
  commandDiscovery: 'dynamic',
  executableCommands: true,
  approvals: 'native_interactive',
  persistentSessions: true,
  interrupt: true,
  questions: true,
  pluginsOrExtensions: true,
  terminalAssistantContract: 'required',
  nativeReconciliation: 'none',
  midTurnInput: 'none',
};
