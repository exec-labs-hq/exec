/** Muse Code CLI capabilities declared from its ACP v1 surface. */

import type { HarnessCapabilities } from '../../protocol.js';

export const MUSE_CODE_CAPABILITIES: HarnessCapabilities = {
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
  nativeReconciliation: 'none',
  midTurnInput: 'none',
};
