/** OpenCode capabilities from its documented REST/SSE server surface. */

import type { HarnessCapabilities } from '../../protocol.js';

export const OPENCODE_CAPABILITIES: HarnessCapabilities = {
  authentication: 'native_cli',
  // OpenCode accepts a model on each request, but Exec binds model provenance
  // to a conversation. A different model therefore starts a different chat.
  modelSelection: 'new_session',
  commandDiscovery: 'static',
  executableCommands: true,
  approvals: 'native_interactive',
  persistentSessions: true,
  interrupt: true,
  // `question` is a native permission category, not a documented free-form
  // question protocol. Do not pretend it is one.
  questions: false,
  pluginsOrExtensions: true,
  terminalAssistantContract: 'required',
  // OpenCode's bounded message snapshot is authoritative for a turn because
  // Exec supplies the native user-message id derived from the durable turn id.
  nativeReconciliation: 'snapshot',
  midTurnInput: 'none',
};
