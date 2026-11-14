/** Grok Build capabilities declared from its documented ACP surface. */

import type { HarnessCapabilities } from '../../protocol.js';

export const GROK_BUILD_CAPABILITIES: HarnessCapabilities = {
  authentication: 'native_cli',
  modelSelection: 'new_session',
  commandDiscovery: 'dynamic',
  executableCommands: true,
  approvals: 'native_interactive',
  persistentSessions: true,
  interrupt: true,
  questions: false,
  pluginsOrExtensions: true,
  terminalAssistantContract: 'required',
  // Grok Build runs over ACP which provides no transcript replay or turn-scoped
  // session file reader. Protected by Brief #1 fallback.
  nativeReconciliation: 'none',
  midTurnInput: 'none',
};
