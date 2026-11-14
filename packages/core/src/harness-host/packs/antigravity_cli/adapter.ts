/**
 * Antigravity CLI Tier A ACP pack (`agy acp`), backed by the shared modular ACP adapter.
 */

import { AcpPackAdapter, type AcpPackAdapterOptions } from '../acp/acpPackAdapter.js';
import { ANTIGRAVITY_CLI_CAPABILITIES } from './capabilities.js';
import { ANTIGRAVITY_ACP_DIALECT } from './dialect.js';
import {
  ANTIGRAVITY_ACP_COMMAND,
  ANTIGRAVITY_CLI_ADAPTER_VERSION,
  ANTIGRAVITY_CLI_HARNESS_ID,
} from './protocol.js';
import {
  antigravityCliConfigurationTargets,
  detectAntigravityCli,
  type AntigravityCliDetection,
} from './settings.js';
import { ANTIGRAVITY_CLI_TRANSCRIPT } from './transcript.js';

export type AntigravityCliAdapterOptions = AcpPackAdapterOptions<AntigravityCliDetection>;

export class AntigravityCliAdapter extends AcpPackAdapter<AntigravityCliDetection> {
  constructor(options: AntigravityCliAdapterOptions) {
    super(
      {
        harnessId: ANTIGRAVITY_CLI_HARNESS_ID,
        displayName: 'Antigravity',
        adapterVersion: ANTIGRAVITY_CLI_ADAPTER_VERSION,
        defaultExecutable: 'agy',
        acpArgs: ANTIGRAVITY_ACP_COMMAND,
        capabilities: ANTIGRAVITY_CLI_CAPABILITIES,
        transcript: ANTIGRAVITY_CLI_TRANSCRIPT,
        dialect: ANTIGRAVITY_ACP_DIALECT,
        detect: detectAntigravityCli,
        configurationTargets: antigravityCliConfigurationTargets,
      },
      options,
    );
  }
}
