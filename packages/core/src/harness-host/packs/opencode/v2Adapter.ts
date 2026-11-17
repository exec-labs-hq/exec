import { AcpPackAdapter, type AcpPackAdapterOptions } from '../acp/acpPackAdapter.js';
import type { AcpDialect } from '../acp/acpDialect.js';
import { OPENCODE_CAPABILITIES } from './capabilities.js';
import { detectOpenCode, openCodeConfigurationTargets, type OpenCodeDetection } from './settings.js';
import { openCodeV2Environment } from './v2Environment.js';
import { AdapterError } from '../../adapter.js';

export const OPENCODE_V2_ADAPTER_VERSION = 'opencode-acp-v2';
export const OPENCODE_V2_CAPABILITIES = {
  ...OPENCODE_CAPABILITIES,
  modelSelection: 'in_session' as const,
  commandDiscovery: 'dynamic' as const,
  // ACP streams and replays through the shared mapper; it supplies no REST snapshot repair.
  nativeReconciliation: 'none' as const,
};

export function openCodeV2Dialect(toolFree = false): AcpDialect {
  return {
    resumePreference: 'resume',
    emptyCatalogNeedsSignIn: true,
    skipPlanModeWhenToolFree: true,
    ...(toolFree ? {
      toolFreeLaunchEnforcesReadOnly: true as const,
      beforeCloseSession: async (client, id) => {
        if (!client.deleteSession) throw new AdapterError('unsupported_capability', 'OpenCode could not remove its private session.');
        await client.deleteSession(id);
      },
    } : {}),
    resolveChildEnvironment: source => ({ extraEnv: openCodeV2Environment(source, toolFree) }),
  };
}

/** OpenCode 2.3's supported stdio API avoids its intentionally incompatible V1 HTTP API. */
export class OpenCodeV2Adapter extends AcpPackAdapter<OpenCodeDetection> {
  constructor(options: AcpPackAdapterOptions<OpenCodeDetection>, toolFree = false) {
    super({
      harnessId: 'opencode', displayName: 'OpenCode', adapterVersion: OPENCODE_V2_ADAPTER_VERSION,
      defaultExecutable: 'opencode', acpArgs: ['acp'], capabilities: OPENCODE_V2_CAPABILITIES,
      transcript: { harnessId: 'opencode', toolFallbackLabel: 'OpenCode tool' },
      dialect: openCodeV2Dialect(toolFree), detect: detectOpenCode,
      configurationTargets: openCodeConfigurationTargets,
    }, options);
  }
}
