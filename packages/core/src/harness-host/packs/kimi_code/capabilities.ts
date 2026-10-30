/** Kimi Code capabilities declared from its documented ACP surface. */

import type { HarnessCapabilities } from '../../protocol.js';

export const KIMI_CODE_CAPABILITIES: HarnessCapabilities = {
  authentication: 'native_cli',
  // ACP can expose an in-session model option, but Exec's durable binding is
  // intentionally immutable.  A changed model starts a new conversation so
  // the recorded provenance remains trustworthy.
  modelSelection: 'new_session',
  commandDiscovery: 'dynamic',
  executableCommands: true,
  approvals: 'native_interactive',
  persistentSessions: true,
  interrupt: true,
  // Kimi's documented ACP permission callback is an approval surface.  Do not
  // claim free-form questions until its ACP payload exposes them distinctly.
  questions: false,
  pluginsOrExtensions: true,
  terminalAssistantContract: 'required',
  // Kimi Code runs over ACP which provides no transcript replay or turn-scoped
  // session file reader. Protected by Brief #1 fallback.
  nativeReconciliation: 'none',
  midTurnInput: 'none',
};
