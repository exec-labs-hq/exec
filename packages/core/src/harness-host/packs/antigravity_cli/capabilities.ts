/** Antigravity CLI capabilities available through documented one-shot mode. */

import type { HarnessCapabilities } from '../../protocol.js';

export const ANTIGRAVITY_CLI_CAPABILITIES: HarnessCapabilities = {
  authentication: 'native_cli',
  // `agy -p` runs one task. Its native model, session, and project controls
  // are TUI-owned, so Exec must not manufacture durable provenance for them.
  modelSelection: 'none',
  commandDiscovery: 'none',
  executableCommands: false,
  // The CLI retains its configured permission policy. One-shot mode has no
  // documented structured callback through which Exec can render a tool card.
  approvals: 'run_scoped',
  persistentSessions: false,
  interrupt: true,
  questions: false,
  pluginsOrExtensions: true,
  terminalAssistantContract: 'required',
  // One-shot mode does not persist native sessions. Protected by Brief #1 fallback.
  nativeReconciliation: 'none',
};
