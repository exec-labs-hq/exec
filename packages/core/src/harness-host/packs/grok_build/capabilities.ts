/** Grok Build capabilities declared from its documented ACP surface. */

import type { HarnessCapabilities } from '../../protocol.js';

export const GROK_BUILD_CAPABILITIES: HarnessCapabilities = {
  authentication: 'native_cli',
  // Grok documents model selection in its TUI and headless interface, but its
  // ACP contract does not promise a stable model-catalog configuration shape.
  // Keep model provenance native-owned until the ACP server advertises one.
  modelSelection: 'native_default_only',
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
