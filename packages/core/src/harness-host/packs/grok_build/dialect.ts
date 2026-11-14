/**
 * Grok Build ACP vendor dialect: initialize `_meta.modelState`, `_meta.availableCommands`,
 * and non-interactive local authentication method selection.
 */

import type * as acp from '@agentclientprotocol/sdk';

import type { HarnessCommand, HarnessModel } from '../../protocol.js';
import { extractReasoningEffortsFromMeta } from '../acp/acpConfigCatalog.js';
import {
  commandsFromAcp,
  selectNonInteractiveAuthMethod,
  type AcpDialect,
} from '../acp/acpDialect.js';

function extractGrokInitModels(init: acp.InitializeResponse | null): HarnessModel[] {
  const meta = init?._meta;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta) || !('modelState' in meta)) {
    return [];
  }
  const state = meta.modelState;
  if (!state || typeof state !== 'object' || Array.isArray(state) || !('availableModels' in state)) {
    return [];
  }
  const available = state.availableModels;
  if (!Array.isArray(available)) return [];
  const currentId = 'currentModelId' in state && typeof state.currentModelId === 'string'
    ? state.currentModelId
    : null;

  const models: HarnessModel[] = [];
  for (const raw of available) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    const modelId = typeof entry.modelId === 'string' ? entry.modelId : '';
    if (!modelId) continue;
    const name = typeof entry.name === 'string' && entry.name.trim() !== '' ? entry.name : modelId;
    const description = typeof entry.description === 'string' && entry.description.trim() !== ''
      ? entry.description
      : undefined;
    const reasoning = extractReasoningEffortsFromMeta(entry._meta);
    models.push({
      id: modelId,
      displayName: name,
      isDefault: currentId !== null && modelId === currentId,
      ...(description ? { description } : {}),
      ...(reasoning.efforts.length > 0 ? {
        efforts: reasoning.efforts,
        ...(reasoning.defaultEffort ? { defaultEffort: reasoning.defaultEffort } : {}),
      } : {}),
    });
  }
  return models;
}

function extractGrokInitCommands(
  init: acp.InitializeResponse | null,
  harnessId: string,
): HarnessCommand[] {
  const meta = init?._meta;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta) || !('availableCommands' in meta)) {
    return [];
  }
  if (!Array.isArray(meta.availableCommands)) return [];
  const rawCommands: acp.AvailableCommand[] = [];
  for (const entry of meta.availableCommands) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.name !== 'string' || record.name.trim() === '') continue;
    const description = typeof record.description === 'string' ? record.description : '';
    rawCommands.push({ name: record.name, description });
  }
  return commandsFromAcp(harnessId, rawCommands);
}

export const GROK_ACP_DIALECT: AcpDialect = {
  selectAuthMethod: (authMethods, env) => {
    const preferred = env.XAI_API_KEY?.trim()
      ? ['xai.api_key', 'cached_token']
      : ['cached_token'];
    return selectNonInteractiveAuthMethod(authMethods, preferred, false);
  },
  extractInitModels: extractGrokInitModels,
  extractInitCommands: extractGrokInitCommands,
};
