/** Restrictive ACP modes must be active or successfully applied before read-only work. */
import type * as acp from '@agentclientprotocol/sdk';
import { AdapterError } from '../../adapter.js';
import type { AcpCatalogResolution, AcpPreferenceClient } from './acpConfigCatalog.js';
import { findSelectOption, selectChoices } from './acpConfigSelectors.js';

export type AcpReadOnlyMode = Pick<AcpCatalogResolution, 'planModeActive' | 'planModeTarget' | 'planModeSource'>;
export interface AcpReadOnlyContext {
  mode: AcpReadOnlyMode;
  readonly displayName: string;
  readonly launchEnforced: boolean;
}

export function resolvePlanMode(
  options: readonly acp.SessionConfigOption[],
  modes?: acp.SessionModeState | null,
): AcpReadOnlyMode {
  const option = findSelectOption(options, (o) => o.category === 'mode' || o.id === 'mode');
  if (option) {
    const planModeActive = option.currentValue === 'plan';
    return {
      planModeTarget: !planModeActive && selectChoices(option).some((c) => c.value === 'plan')
        ? { kind: 'config', configId: option.id, value: 'plan' } : null,
      planModeActive,
      planModeSource: 'config',
    };
  }
  const planModeActive = modes?.currentModeId === 'plan';
  return {
    planModeTarget: !planModeActive && modes?.availableModes?.some((m) => m.id === 'plan')
      ? { kind: 'mode', modeId: 'plan' } : null,
    planModeActive,
    planModeSource: modes ? 'session' : 'none',
  };
}

export function refreshAcpReadOnlyMode(previous: AcpReadOnlyMode, options: readonly acp.SessionConfigOption[]): AcpReadOnlyMode {
  const current = resolvePlanMode(options);
  return current.planModeSource !== 'config' && previous.planModeSource === 'session' ? previous : current;
}

export async function enforceAcpReadOnly(params: {
  client: AcpPreferenceClient;
  sessionId: string;
  displayName: string;
  catalog: AcpReadOnlyMode;
  wantsPlanMode: boolean;
  readOnlyRequired: boolean;
  launchEnforced: boolean;
}): Promise<'already_active' | 'applied' | 'unavailable'> {
  const { client, sessionId, catalog } = params;
  if (catalog.planModeActive) return 'already_active';
  const target = catalog.planModeTarget;
  if (params.wantsPlanMode && target) {
    if (target.kind === 'config' && client.setConfigOption) {
      const reply = await client.setConfigOption({ sessionId, configId: target.configId, value: target.value });
      if (!Array.isArray(reply?.configOptions) || resolvePlanMode(reply.configOptions).planModeActive) return 'applied';
    }
    if (target.kind === 'mode' && client.setSessionMode) {
      await client.setSessionMode(sessionId, target.modeId);
      return 'applied';
    }
  }
  if (params.readOnlyRequired && !params.launchEnforced) {
    throw new AdapterError('unsupported_capability', `${params.displayName} cannot enforce read-only work in this conversation.`);
  }
  return 'unavailable';
}
