/**
 * Grok Build ACP pack, backed by the shared modular ACP adapter.
 */

import { AcpPackAdapter, type AcpPackAdapterOptions } from '../acp/acpPackAdapter.js';
import { GROK_BUILD_CAPABILITIES } from './capabilities.js';
import { GROK_ACP_DIALECT } from './dialect.js';
import { GROK_BUILD_ACP_COMMAND, GROK_BUILD_ADAPTER_VERSION, GROK_BUILD_HARNESS_ID } from './protocol.js';
import { detectGrokBuild, grokBuildConfigurationTargets, type GrokBuildDetection } from './settings.js';
import { GROK_BUILD_TRANSCRIPT } from './transcript.js';

export type GrokBuildAdapterOptions = AcpPackAdapterOptions<GrokBuildDetection>;

export class GrokBuildAdapter extends AcpPackAdapter<GrokBuildDetection> {
  constructor(options: GrokBuildAdapterOptions) {
    super(
      {
        harnessId: GROK_BUILD_HARNESS_ID,
        displayName: 'Grok Build',
        adapterVersion: GROK_BUILD_ADAPTER_VERSION,
        defaultExecutable: 'grok',
        acpArgs: GROK_BUILD_ACP_COMMAND,
        capabilities: GROK_BUILD_CAPABILITIES,
        transcript: GROK_BUILD_TRANSCRIPT,
        dialect: GROK_ACP_DIALECT,
        detect: detectGrokBuild,
        configurationTargets: grokBuildConfigurationTargets,
      },
      options,
    );
  }
}
