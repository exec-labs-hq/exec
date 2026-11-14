/** GitHub Copilot CLI capabilities declared from its documented ACP surface. */

import type { HarnessCapabilities } from '../../protocol.js';

export const COPILOT_CAPABILITIES: HarnessCapabilities = {
  authentication: 'native_cli',
  modelSelection: 'in_session',
  commandDiscovery: 'dynamic',
  executableCommands: true,
  approvals: 'native_interactive',
  persistentSessions: true,
  interrupt: true,
  questions: false,
  pluginsOrExtensions: true,
  terminalAssistantContract: 'required',
  // Copilot runs over ACP which provides no transcript replay or turn-scoped
  // session file reader. Protected by Brief #1 fallback.
  nativeReconciliation: 'none',
  midTurnInput: 'none',
};
