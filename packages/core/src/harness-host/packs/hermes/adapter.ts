/** Hermes ACP pack adapter and non-interactive local credential selection. */

import { selectNonInteractiveAuthMethod, type AcpDialect } from '../acp/acpDialect.js';
import { AcpPackAdapter, type AcpPackAdapterOptions } from '../acp/acpPackAdapter.js';
import type { AcpTranscriptDescriptor } from '../acp/transcriptMapper.js';
import { HERMES_CAPABILITIES } from './capabilities.js';
import { HERMES_ACP_COMMAND, HERMES_ADAPTER_VERSION, HERMES_HARNESS_ID } from './protocol.js';
import { createHermesSessionConfigOverlay, enrichHermesModelsWithEfforts } from './reasoningEffort.js';
import { detectHermes, hermesConfigurationTargets, type HermesDetection } from './settings.js';

export const HERMES_TRANSCRIPT: AcpTranscriptDescriptor = {
  harnessId: HERMES_HARNESS_ID,
  toolFallbackLabel: 'Hermes tool',
};

export const HERMES_ACP_DIALECT: AcpDialect = {
  selectAuthMethod: (authMethods) =>
    selectNonInteractiveAuthMethod(authMethods, ['openai-api'], true),
  enrichModels: enrichHermesModelsWithEfforts,
  resolveChildEnvironment: (sourceEnv, initialEffort) => {
    const overlay = createHermesSessionConfigOverlay(sourceEnv, initialEffort);
    return {
      extraEnv: { HERMES_CONFIG_PATH: overlay.configPath },
      setEffort: overlay.setEffort,
      cleanup: overlay.cleanup,
    };
  },
};

export type HermesAdapterOptions = AcpPackAdapterOptions<HermesDetection>;

export class HermesAdapter extends AcpPackAdapter<HermesDetection> {
  constructor(options: HermesAdapterOptions) {
    super(
      {
        harnessId: HERMES_HARNESS_ID,
        displayName: 'Hermes',
        adapterVersion: HERMES_ADAPTER_VERSION,
        defaultExecutable: 'hermes',
        acpArgs: HERMES_ACP_COMMAND,
        capabilities: HERMES_CAPABILITIES,
        transcript: HERMES_TRANSCRIPT,
        dialect: HERMES_ACP_DIALECT,
        detect: detectHermes,
        configurationTargets: hermesConfigurationTargets,
      },
      options,
    );
  }
}
