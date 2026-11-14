/**
 * Unified ACP model, reasoning-effort, and read-only mode catalog extraction.
 */

import type * as acp from '@agentclientprotocol/sdk';

import type { HarnessModel, HarnessModelEffort } from '../../protocol.js';
import { findSelectOption, selectChoices } from './acpConfigSelectors.js';
import { resolvePlanMode } from './acpReadOnly.js';

export interface AcpSessionModelEntry {
  readonly modelId: string;
  readonly name: string;
  readonly description?: string | null;
  readonly _meta?: Readonly<Record<string, unknown>> | null;
}

export interface AcpSessionModelsState {
  readonly availableModels: readonly AcpSessionModelEntry[];
  readonly currentModelId?: string | null;
}

export interface AcpSessionConfigSnapshot {
  readonly configOptions: readonly acp.SessionConfigOption[];
  readonly sessionModels?: AcpSessionModelsState | null;
  readonly sessionModes?: acp.SessionModeState | null;
  readonly initModels: readonly HarnessModel[];
}

export type AcpPlanModeTarget =
  | { readonly kind: 'config'; readonly configId: string; readonly value: string }
  | { readonly kind: 'mode'; readonly modeId: string };

export interface AcpCatalogResolution {
  readonly models: HarnessModel[];
  readonly selectedModelId: string | null;
  readonly modelConfigId: string | null;
  readonly thoughtConfigId: string | null;
  readonly currentEffort: string | null;
  readonly planModeTarget: AcpPlanModeTarget | null;
  readonly planModeActive?: boolean;
  readonly planModeSource?: 'config' | 'session' | 'none';
  readonly fallbackEffortModelIds?: ReadonlySet<string>;
}

export interface AcpPreferenceClient {
  setConfigOption?(request: acp.SetSessionConfigOptionRequest): Promise<acp.SetSessionConfigOptionResponse>;
  setSessionModel?(sessionId: string, modelId: string): Promise<unknown>;
  setSessionMode?(sessionId: string, modeId: string): Promise<acp.SetSessionModeResponse>;
}

import { boundModelCatalog, deriveVariantEfforts, extractReasoningEffortsFromMeta, indexVariantEfforts } from './acpEffortCatalog.js';

export { boundModelCatalog, deriveVariantEfforts, extractReasoningEffortsFromMeta };

export function extractAcpCatalog(snapshot: AcpSessionConfigSnapshot): AcpCatalogResolution {
  const variants = indexVariantEfforts(snapshot.sessionModels);
  const fallbackEffortModelIds = new Set<string>();
  const applyFallback = (model: HarnessModel): HarnessModel => {
    if (!model.efforts?.length && thoughtEfforts.length > 0) fallbackEffortModelIds.add(model.id);
    return withFallbackEfforts(model, thoughtEfforts, thoughtDefault);
  };
  const thoughtOption = findSelectOption(
    snapshot.configOptions,
    (o) => o.category === 'thought_level' || o.id === 'thinking' || o.id === 'thought_level',
  );
  const thoughtEfforts: HarnessModelEffort[] = thoughtOption
    ? selectChoices(thoughtOption).map((c) => ({
      id: c.value,
      ...(c.description ? { description: c.description } : {}),
    }))
    : [];
  const thoughtDefault = thoughtOption?.currentValue || undefined;
  const { planModeTarget, planModeActive, planModeSource } = resolvePlanMode(snapshot.configOptions, snapshot.sessionModes);

  const modelOption = findSelectOption(
    snapshot.configOptions,
    (o) => o.category === 'model' || o.id === 'model',
  );
  if (modelOption) {
    const choices = selectChoices(modelOption);
    if (choices.length > 0) {
      const selectedModelId = modelOption.currentValue ?? null;
      return {
        models: boundModelCatalog(choices.map((c) => {
          const variantEfforts = variants.get(c.value) ?? [];
          const baseModel: HarnessModel = {
            id: c.value,
            displayName: c.name,
            isDefault: c.value === modelOption.currentValue,
            ...(c.description ? { description: c.description } : {}),
            ...(variantEfforts.length > 0
              ? {
                efforts: variantEfforts,
                defaultEffort:
                  variantEfforts.find((e) => e.id === thoughtDefault)?.id
                  ?? variantEfforts.find((e) => e.id === 'medium')?.id
                  ?? variantEfforts[Math.floor((variantEfforts.length - 1) / 2)]?.id,
              }
              : {}),
          };
          return applyFallback(baseModel);
        }), selectedModelId),
        selectedModelId,
        modelConfigId: modelOption.id,
        thoughtConfigId: thoughtOption?.id ?? null,
        currentEffort: thoughtDefault ?? null,
        planModeTarget, planModeActive, planModeSource, fallbackEffortModelIds,
      };
    }
  }

  const sessionModels = snapshot.sessionModels;
  if (sessionModels && Array.isArray(sessionModels.availableModels) && sessionModels.availableModels.length > 0) {
    const models = sessionModels.availableModels
      .filter((entry) => typeof entry.modelId === 'string' && entry.modelId !== '')
      .map((entry) => {
        const metaEfforts = extractReasoningEffortsFromMeta(entry._meta);
        return applyFallback({
          id: entry.modelId,
          displayName: entry.name || entry.modelId,
          isDefault: entry.modelId === sessionModels.currentModelId,
          ...(entry.description ? { description: entry.description } : {}),
          ...(metaEfforts.efforts.length > 0 ? {
            efforts: metaEfforts.efforts,
            ...(metaEfforts.defaultEffort ? { defaultEffort: metaEfforts.defaultEffort } : {}),
          } : {}),
        });
      });
    if (models.length > 0) {
      const selectedModelId = sessionModels.currentModelId ?? null;
      return {
        models: boundModelCatalog(models, selectedModelId),
        selectedModelId,
        modelConfigId: null,
        thoughtConfigId: thoughtOption?.id ?? null,
        currentEffort: thoughtDefault ?? null,
        planModeTarget, planModeActive, planModeSource, fallbackEffortModelIds,
      };
    }
  }

  const initModels = snapshot.initModels.map(applyFallback);
  const selectedModelId = initModels.find((m) => m.isDefault)?.id ?? null;
  return {
    models: boundModelCatalog(initModels, selectedModelId),
    selectedModelId,
    modelConfigId: null,
    thoughtConfigId: thoughtOption?.id ?? null,
    currentEffort: thoughtDefault ?? null,
    planModeTarget, planModeActive, planModeSource, fallbackEffortModelIds,
  };
}

export { applyAcpSessionPreferences, applyAcpTurnEffort } from './acpSessionPreferences.js';

function withFallbackEfforts(
  model: HarnessModel,
  efforts: readonly HarnessModelEffort[],
  defaultEffort: string | undefined,
): HarnessModel {
  if ((model.efforts && model.efforts.length > 0) || efforts.length === 0) return model;
  return { ...model, efforts: [...efforts], ...(defaultEffort ? { defaultEffort } : {}) };
}
