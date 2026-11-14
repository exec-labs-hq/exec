/** OMP ACP pack adapter. */

import { AcpPackAdapter, type AcpPackAdapterOptions } from '../acp/acpPackAdapter.js';
import type { AcpTranscriptDescriptor } from '../acp/transcriptMapper.js';
import { OMP_CAPABILITIES } from './capabilities.js';
import { OMP_ACP_DIALECT } from './dialect.js';
import { OMP_ACP_COMMAND, OMP_ADAPTER_VERSION, OMP_HARNESS_ID } from './protocol.js';
import { detectOmp, ompConfigurationTargets, type OmpDetection } from './settings.js';

export const OMP_TRANSCRIPT: AcpTranscriptDescriptor = {
  harnessId: OMP_HARNESS_ID,
  toolFallbackLabel: 'OMP tool',
};

export type OmpAdapterOptions = AcpPackAdapterOptions<OmpDetection>;

export class OmpAdapter extends AcpPackAdapter<OmpDetection> {
  constructor(options: OmpAdapterOptions) {
    super(
      {
        harnessId: OMP_HARNESS_ID,
        displayName: 'OMP',
        adapterVersion: OMP_ADAPTER_VERSION,
        defaultExecutable: 'omp',
        acpArgs: OMP_ACP_COMMAND,
        capabilities: OMP_CAPABILITIES,
        transcript: OMP_TRANSCRIPT,
        dialect: OMP_ACP_DIALECT,
        detect: detectOmp,
        configurationTargets: ompConfigurationTargets,
      },
      options,
    );
  }
}
