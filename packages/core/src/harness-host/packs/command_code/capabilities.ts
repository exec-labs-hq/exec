/** Command Code capabilities available through its documented safe headless mode. */

import type { HarnessCapabilities } from '../../protocol.js';

export const COMMAND_CODE_CAPABILITIES: HarnessCapabilities = {
  authentication: 'native_cli',
  // The documented headless mode accepts an optional model flag, but a
  // process-per-task invocation cannot truthfully preserve that selection as
  // durable conversation provenance.
  modelSelection: 'none',
  commandDiscovery: 'none',
  executableCommands: false,
  // Command Code headless mode blocks writes by default. This pack explicitly
  // runs in plan mode and has no per-tool approval callback to expose.
  approvals: 'run_scoped',
  persistentSessions: false,
  interrupt: true,
  questions: false,
  pluginsOrExtensions: false,
  terminalAssistantContract: 'required',
  // One-shot headless mode does not persist native sessions. Protected by Brief #1 fallback.
  nativeReconciliation: 'none',
};
