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
  nativeReconciliation: 'none',
};
