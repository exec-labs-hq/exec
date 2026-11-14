import { AdapterError, type CreateSessionRequest } from '../../adapter.js';
import type { HarnessModelEffort } from '../../protocol.js';
import { extractAcpCatalog, type AcpCatalogResolution, type AcpPreferenceClient } from './acpConfigCatalog.js';
import { findSelectOption, selectChoices } from './acpConfigSelectors.js';
import { enforceAcpReadOnly, refreshAcpReadOnlyMode, type AcpReadOnlyContext, type AcpReadOnlyMode } from './acpReadOnly.js';

export interface AppliedAcpSessionPreferences {
  readonly resolvedModelId: string | null;
  readonly thoughtConfigId: string | null;
  readonly currentEffort: string | null;
  readonly refreshedEfforts?: readonly HarnessModelEffort[];
  readonly restrictiveMode: 'already_active' | 'applied' | 'unavailable';
  readonly readOnlyContext?: AcpReadOnlyContext;
}

export async function applyAcpSessionPreferences(params: {
  readonly client: AcpPreferenceClient;
  readonly sessionId: string;
  readonly displayName: string;
  readonly request: Pick<CreateSessionRequest, 'modelId' | 'filePolicy' | 'sessionMode'>;
  readonly catalog: AcpCatalogResolution;
  readonly skipPlanModeWhenToolFree?: boolean;
  readonly readOnlyLaunchEnforced?: boolean;
}): Promise<AppliedAcpSessionPreferences> {
  const { client, sessionId, displayName, request, catalog, skipPlanModeWhenToolFree } = params;
  let mode: AcpReadOnlyMode = { planModeActive: catalog.planModeActive, planModeTarget: catalog.planModeTarget,
    planModeSource: catalog.planModeSource };
  let resolvedModelId = catalog.selectedModelId;
  let thoughtConfigId = catalog.thoughtConfigId;
  let currentEffort = catalog.currentEffort;
  let refreshedEfforts: readonly HarnessModelEffort[] | undefined;

  if (request.modelId) {
    if (catalog.models.length === 0) {
      throw new AdapterError('unsupported_capability', `${displayName} chooses its native model for this conversation.`);
    }
    if (!catalog.models.some((m) => m.id === request.modelId)) {
      throw new AdapterError('invalid_request', `Choose a ${displayName} model from the ${displayName} model list.`);
    }
    if (request.modelId !== catalog.selectedModelId) {
      if (catalog.modelConfigId && client.setConfigOption) {
        const reply = await client.setConfigOption({
          sessionId,
          configId: catalog.modelConfigId,
          value: request.modelId,
        });
        if (reply && Array.isArray(reply.configOptions)) {
          const updated = extractAcpCatalog({ configOptions: reply.configOptions, initModels: [] });
          mode = refreshAcpReadOnlyMode(mode, reply.configOptions);
          if (updated.thoughtConfigId) thoughtConfigId = updated.thoughtConfigId;
          if (updated.currentEffort) currentEffort = updated.currentEffort;
          const active = updated.models.find((m) => m.id === request.modelId);
          if (active?.efforts) {
            refreshedEfforts = active.efforts;
          } else {
            const thoughtOpt = findSelectOption(
              reply.configOptions,
              (o) => o.category === 'thought_level' || o.id === 'thinking' || o.id === 'thought_level',
            );
            if (thoughtOpt) {
              refreshedEfforts = selectChoices(thoughtOpt).map((c) => ({
                id: c.value,
                ...(c.description ? { description: c.description } : {}),
              }));
            }
          }
        }
      } else if (client.setSessionModel) {
        await client.setSessionModel(sessionId, request.modelId);
      }
    }
    resolvedModelId = request.modelId;
  }
  const wantsPlanMode =
    request.filePolicy === 'read_only'
    || (request.sessionMode === 'tool_free_output' && !skipPlanModeWhenToolFree);
  const restrictiveMode = await enforceAcpReadOnly({
    client, sessionId, displayName, catalog: mode, wantsPlanMode,
    readOnlyRequired: request.filePolicy === 'read_only',
    launchEnforced: params.readOnlyLaunchEnforced === true,
  });
  if (restrictiveMode === 'applied') mode = { ...mode, planModeActive: true, planModeTarget: null };
  return {
    resolvedModelId,
    restrictiveMode,
    ...(request.filePolicy === 'read_only' ? { readOnlyContext: {
      mode, displayName, launchEnforced: params.readOnlyLaunchEnforced === true,
    } } : {}),
    thoughtConfigId,
    currentEffort,
    ...(refreshedEfforts ? { refreshedEfforts } : {}),
  };
}

export async function applyAcpTurnEffort(params: {
  readonly client: AcpPreferenceClient;
  readonly sessionId: string;
  readonly thoughtConfigId: string | null;
  readonly currentEffort: string | null;
  readonly requestedEffort?: string;
  readonly allowedEfforts?: readonly HarnessModelEffort[];
  readonly readOnly?: AcpReadOnlyContext;
}): Promise<string | null> {
  const { client, sessionId, thoughtConfigId, currentEffort, requestedEffort, allowedEfforts } = params;
  if (!requestedEffort || !thoughtConfigId || requestedEffort === currentEffort || !client.setConfigOption) {
    return currentEffort;
  }
  if (
    allowedEfforts
    && allowedEfforts.length > 0
    && !allowedEfforts.some((entry) => entry.id === requestedEffort)
  ) {
    return currentEffort;
  }
  const reply = await client.setConfigOption({ sessionId, configId: thoughtConfigId, value: requestedEffort });
  if (params.readOnly && Array.isArray(reply?.configOptions)) {
    const context = params.readOnly;
    context.mode = refreshAcpReadOnlyMode(context.mode, reply.configOptions);
    const applied = await enforceAcpReadOnly({ client, sessionId, displayName: context.displayName,
      catalog: context.mode, wantsPlanMode: true, readOnlyRequired: true, launchEnforced: context.launchEnforced });
    if (applied === 'applied') context.mode = { ...context.mode, planModeActive: true, planModeTarget: null };
  }
  return requestedEffort;
}
