/**
 * Kimi Code ACP pack, backed by the shared modular ACP adapter.
 */

import type { AcpDialect } from '../acp/acpDialect.js';
import { AcpPackAdapter, type AcpPackAdapterOptions } from '../acp/acpPackAdapter.js';
import { KIMI_CODE_CAPABILITIES } from './capabilities.js';
import { KIMI_ACP_COMMAND, KIMI_CODE_ADAPTER_VERSION, KIMI_CODE_HARNESS_ID } from './protocol.js';
import { detectKimiCode, kimiCodeConfigurationTargets, type KimiCodeDetection } from './settings.js';
import { KIMI_CODE_TRANSCRIPT } from './transcript.js';

const KIMI_HIGHSPEED_EFFORTS = [{ id: 'on' }, { id: 'max' }] as const;
const KIMI_STANDARD_EFFORTS = [{ id: 'low' }, { id: 'high' }, { id: 'max' }] as const;

export const KIMI_CODE_ACP_DIALECT: AcpDialect = {
  enrichModels: (models, context) =>
    models.map((model) => {
      if (context) {
        if (!context.thoughtConfigId && !context.hasLaunchEffortSetter) return model;
        if (model.id === context.selectedModelId) return model;
        if (context.fallbackEffortModelIds && !context.fallbackEffortModelIds.has(model.id)) return model;
      }
      const bare = model.id.toLowerCase();
      const efforts = bare.endsWith('kimi-for-coding-highspeed')
        ? [...KIMI_HIGHSPEED_EFFORTS]
        : [...KIMI_STANDARD_EFFORTS];
      const defaultEffort = efforts.some((e) => e.id === model.defaultEffort)
        ? model.defaultEffort
        : 'max';
      return { ...model, efforts, defaultEffort };
    }),
};

export type KimiCodeAdapterOptions = AcpPackAdapterOptions<KimiCodeDetection>;

export class KimiCodeAdapter extends AcpPackAdapter<KimiCodeDetection> {
  constructor(options: KimiCodeAdapterOptions) {
    super(
      {
        harnessId: KIMI_CODE_HARNESS_ID,
        displayName: 'Kimi Code',
        adapterVersion: KIMI_CODE_ADAPTER_VERSION,
        defaultExecutable: 'kimi',
        acpArgs: KIMI_ACP_COMMAND.start,
        capabilities: KIMI_CODE_CAPABILITIES,
        transcript: KIMI_CODE_TRANSCRIPT,
        dialect: KIMI_CODE_ACP_DIALECT,
        detect: detectKimiCode,
        configurationTargets: kimiCodeConfigurationTargets,
      },
      options,
    );
  }
}
