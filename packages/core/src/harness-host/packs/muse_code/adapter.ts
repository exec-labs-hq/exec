/** Muse Code ACP pack adapter. */

import type { AcpDialect } from '../acp/acpDialect.js';
import { AcpPackAdapter, type AcpPackAdapterOptions } from '../acp/acpPackAdapter.js';
import type { AcpTranscriptDescriptor } from '../acp/transcriptMapper.js';
import { MUSE_CODE_CAPABILITIES } from './capabilities.js';
import {
  museNeedsContributorModeOff,
  resolveMuseChildEnv,
  resolveMusePromptRetryArgs,
} from './museState.js';
import { MUSE_CODE_ACP_COMMAND, MUSE_CODE_ADAPTER_VERSION, MUSE_CODE_HARNESS_ID } from './protocol.js';
import { detectMuseCode, museCodeConfigurationTargets, type MuseCodeDetection } from './settings.js';
export const MUSE_CODE_TRANSCRIPT: AcpTranscriptDescriptor = {
  harnessId: MUSE_CODE_HARNESS_ID,
  toolFallbackLabel: 'Muse Code tool',
};

const MUSE_META_EFFORTS = [
  { id: 'minimal' },
  { id: 'low' },
  { id: 'medium' },
  { id: 'high' },
  { id: 'xhigh' },
] as const;

export const MUSE_CODE_ACP_DIALECT: AcpDialect = {
  launchesWithModel: true,
  resolveChildEnvironment: (sourceEnv) => ({ extraEnv: resolveMuseChildEnv(sourceEnv) }),
  enrichModels: (models) =>
    models.map((model) =>
      model.efforts && model.efforts.length > 0
        ? model
        : { ...model, efforts: [...MUSE_META_EFFORTS], defaultEffort: 'high' },
    ),
  resolveLaunchArgs: ({ baseArgs, modelId, effort, env }) => [
    ...baseArgs,
    ...(museNeedsContributorModeOff({ modelId, env }) ? ['--contributor-mode', 'off'] : []),
    ...(modelId ? ['--model', modelId] : []),
    ...(effort ? ['-c', `reasoning_effort=${JSON.stringify(effort)}`] : []),
  ],
  resolvePromptRetryArgs: resolveMusePromptRetryArgs,
};

export type MuseCodeAdapterOptions = AcpPackAdapterOptions<MuseCodeDetection>;

export class MuseCodeAdapter extends AcpPackAdapter<MuseCodeDetection> {
  constructor(options: MuseCodeAdapterOptions) {
    super(
      {
        harnessId: MUSE_CODE_HARNESS_ID,
        displayName: 'Muse Code',
        adapterVersion: MUSE_CODE_ADAPTER_VERSION,
        defaultExecutable: 'muse',
        acpArgs: MUSE_CODE_ACP_COMMAND,
        capabilities: MUSE_CODE_CAPABILITIES,
        transcript: MUSE_CODE_TRANSCRIPT,
        dialect: MUSE_CODE_ACP_DIALECT,
        detect: detectMuseCode,
        configurationTargets: museCodeConfigurationTargets,
      },
      options,
    );
  }
}
