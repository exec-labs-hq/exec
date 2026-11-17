/** Native terminals opt in explicitly; managed sessions always retain their private pipe. */
import { openPiMcpExtensionWire } from './extensionWire.js';
import { PiTerminalMcpWire } from './terminalWire.js';

export function openPiMcpRuntimeWire(env: Readonly<Record<string, string | undefined>> = process.env) {
  return env.EXEC_PI_NATIVE_MCP === '1' && env.EXEC_PI_MCP_FD === undefined
    ? new PiTerminalMcpWire(env) : openPiMcpExtensionWire();
}
