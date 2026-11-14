/**
 * Reasoning-effort extraction helpers for ACP model metadata and variant slugs.
 */

import type { HarnessModel, HarnessModelEffort } from '../../protocol.js';
import type { AcpSessionModelsState } from './acpConfigCatalog.js';

const KNOWN_EFFORT_ORDER = [
  'off',
  'none',
  'minimal',
  'on',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'auto',
] as const;

export function extractReasoningEffortsFromMeta(meta: unknown): {
  efforts: HarnessModelEffort[];
  defaultEffort?: string;
} {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return { efforts: [] };
  const rawList = 'reasoningEfforts' in meta && Array.isArray(meta.reasoningEfforts)
    ? meta.reasoningEfforts
    : [];
  const supports = 'supportsReasoningEffort' in meta ? meta.supportsReasoningEffort : undefined;
  if (supports === false) return { efforts: [] };
  if (rawList.length === 0 && supports !== true) return { efforts: [] };

  const efforts: HarnessModelEffort[] = [];
  let explicitDefault: string | undefined;
  let currentMatch: string | undefined;
  const reported = 'reasoningEffort' in meta && typeof meta.reasoningEffort === 'string'
    ? meta.reasoningEffort
    : undefined;

  for (const item of rawList) {
    if (typeof item === 'string' && item.trim() !== '') {
      efforts.push({ id: item });
      if (item === reported) currentMatch ??= item;
      continue;
    }
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rawId = 'id' in item && typeof item.id === 'string' && item.id.trim() !== ''
        ? item.id
        : 'value' in item && typeof item.value === 'string' && item.value.trim() !== ''
          ? item.value
          : undefined;
      if (!rawId) continue;
      const desc = 'description' in item && typeof item.description === 'string' && item.description.trim() !== ''
        ? item.description
        : undefined;
      efforts.push({ id: rawId, ...(desc ? { description: desc } : {}) });
      if ('default' in item && item.default === true) explicitDefault ??= rawId;
      const val = 'value' in item && typeof item.value === 'string' ? item.value : undefined;
      if (reported && (val === reported || rawId === reported)) currentMatch ??= rawId;
    }
  }
  const defaultEffort = currentMatch ?? explicitDefault;
  return { efforts, ...(defaultEffort ? { defaultEffort } : {}) };
}

export function indexVariantEfforts(sessionModels?: AcpSessionModelsState | null): ReadonlyMap<string, HarnessModelEffort[]> {
  const found = new Map<string, Set<string>>();
  for (const entry of sessionModels?.availableModels ?? []) {
    const id = entry.modelId;
    if (typeof id !== 'string') continue;
    const separator = id.lastIndexOf('-');
    if (separator < 0) continue;
    const suffix = id.slice(separator + 1).trim().toLowerCase();
    if (!(KNOWN_EFFORT_ORDER as readonly string[]).includes(suffix)) continue;
    const base = id.slice(0, separator);
    const tiers = found.get(base) ?? new Set<string>();
    tiers.add(suffix);
    found.set(base, tiers);
  }
  return new Map([...found].map(([base, tiers]) => [
    base, KNOWN_EFFORT_ORDER.filter((tier) => tiers.has(tier)).map((id) => ({ id })),
  ]));
}

export function deriveVariantEfforts(
  baseModelId: string,
  sessionModels?: AcpSessionModelsState | null,
): HarnessModelEffort[] {
  return indexVariantEfforts(sessionModels).get(baseModelId) ?? [];
}

export const MAX_MODELS_JSON_BYTES = 384 * 1024;

function compactModelDescription(model: HarnessModel): HarnessModel {
  if (!model.description) return model;
  const trimmed = model.description.trim();
  if (trimmed === '' || trimmed === model.id || trimmed === model.displayName) {
    const { description: _omitted, ...rest } = model;
    return rest;
  }
  return model;
}

export function boundModelCatalog(
  models: readonly HarnessModel[],
  selectedModelId: string | null,
): HarnessModel[] {
  if (models.length === 0) return [];
  const compacted = models.map(compactModelDescription);
  if (Buffer.byteLength(JSON.stringify(compacted), 'utf8') <= MAX_MODELS_JSON_BYTES) {
    return compacted;
  }
  const ordered = [
    ...compacted.filter((m) => m.id === selectedModelId || m.isDefault),
    ...compacted.filter((m) => m.id !== selectedModelId && !m.isDefault),
  ];
  const accepted: HarnessModel[] = [];
  let usedBytes = 2;
  for (const item of ordered) {
    const itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
    if (usedBytes + itemBytes > MAX_MODELS_JSON_BYTES) break;
    usedBytes += itemBytes;
    accepted.push(item);
  }
  return accepted;
}
