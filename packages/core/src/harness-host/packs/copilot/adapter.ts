/**
 * GitHub Copilot CLI ACP pack, backed by the shared modular ACP adapter.
 */

import { AcpPackAdapter, type AcpPackAdapterOptions } from '../acp/acpPackAdapter.js';
import { COPILOT_CAPABILITIES } from './capabilities.js';
import { COPILOT_ACP_DIALECT } from './dialect.js';
import { COPILOT_ACP_COMMAND, COPILOT_ADAPTER_VERSION, COPILOT_HARNESS_ID } from './protocol.js';
import { copilotConfigurationTargets, detectCopilot, type CopilotDetection } from './settings.js';
import { COPILOT_TRANSCRIPT } from './transcript.js';

export type CopilotAdapterOptions = AcpPackAdapterOptions<CopilotDetection>;

export class CopilotAdapter extends AcpPackAdapter<CopilotDetection> {
  constructor(options: CopilotAdapterOptions) {
    super(
      {
        harnessId: COPILOT_HARNESS_ID,
        displayName: 'Copilot',
        adapterVersion: COPILOT_ADAPTER_VERSION,
        defaultExecutable: 'copilot',
        acpArgs: COPILOT_ACP_COMMAND,
        capabilities: COPILOT_CAPABILITIES,
        transcript: COPILOT_TRANSCRIPT,
        dialect: COPILOT_ACP_DIALECT,
        notInstalledDetail: 'Install GitHub Copilot CLI to use it in Exec.',
        detect: detectCopilot,
        configurationTargets: copilotConfigurationTargets,
      },
      options,
    );
  }
}
