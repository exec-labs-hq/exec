/**
 * Muse Code local settings, catalog inspection, child environment forwarding,
 * and contributor-mode compatibility helpers.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { readUserShellEnvVar } from '../../transport/loginShellEnv.js';

const MAX_MUSE_JSON_BYTES = 256 * 1024;
const MAX_CATALOG_FILES = 8;
const CONTRIBUTOR_SUFFIX = '-contributor';

export interface MuseLocalState {
  readonly configuredModelId: string | null;
  readonly contributorModeEnabled: boolean;
  readonly catalogModels: ReadonlySet<string>;
  readonly contributorSupportedModels: ReadonlySet<string>;
}

export function resolveMuseConfigDir(
  sourceEnv?: Readonly<Record<string, string | undefined>>,
  homeDir?: string,
): string {
  const xdgConfig = sourceEnv?.XDG_CONFIG_HOME?.trim();
  if (xdgConfig) return join(xdgConfig, 'muse');
  const home = homeDir ?? sourceEnv?.HOME?.trim() ?? homedir();
  return join(home, '.config', 'muse');
}

export function resolveMuseDataDir(
  sourceEnv?: Readonly<Record<string, string | undefined>>,
  homeDir?: string,
): string {
  const xdgData = sourceEnv?.XDG_DATA_HOME?.trim();
  if (xdgData) return join(xdgData, 'muse');
  const home = homeDir ?? sourceEnv?.HOME?.trim() ?? homedir();
  return join(home, '.local', 'share', 'muse');
}

export function resolveMuseChildEnv(
  sourceEnv?: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const env = sourceEnv ?? process.env;
  const resolved: Record<string, string> = {};
  const metaApiKey = env.META_API_KEY?.trim()
    || (sourceEnv === undefined ? readUserShellEnvVar('META_API_KEY')?.trim() : undefined);
  if (metaApiKey) resolved.META_API_KEY = metaApiKey;
  const xdgDataHome = env.XDG_DATA_HOME?.trim();
  if (xdgDataHome) resolved.XDG_DATA_HOME = xdgDataHome;
  return resolved;
}

function readBoundedJson(filePath: string): unknown {
  try {
    const stats = statSync(filePath);
    if (!stats.isFile() || stats.size <= 0 || stats.size > MAX_MUSE_JSON_BYTES) return null;
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function readMuseLocalState(options: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
} = {}): MuseLocalState {
  const configDir = resolveMuseConfigDir(options.env, options.homeDir);
  const dataDir = resolveMuseDataDir(options.env, options.homeDir);

  let configuredModelId: string | null = null;
  let contributorModeEnabled = false;

  const settings = readBoundedJson(join(configDir, 'settings.json'));
  if (settings && typeof settings === 'object') {
    if ('model' in settings && typeof settings.model === 'string' && settings.model.trim() !== '') {
      configuredModelId = settings.model.trim();
    }
    if ('contributor_mode_enabled' in settings) {
      contributorModeEnabled = settings.contributor_mode_enabled === true;
    }
  }

  const catalogModels = new Set<string>();
  const contributorVariants = new Set<string>();

  try {
    const catalogDir = join(dataDir, 'model-catalog');
    const files = readdirSync(catalogDir)
      .filter((entry) => entry.endsWith('.json'))
      .slice(0, MAX_CATALOG_FILES);
    for (const file of files) {
      const parsed = readBoundedJson(join(catalogDir, file));
      if (!parsed || typeof parsed !== 'object' || !('rows' in parsed) || !Array.isArray(parsed.rows)) {
        continue;
      }
      for (const row of parsed.rows) {
        if (!row || typeof row !== 'object' || !('model_id' in row)) continue;
        const modelId = row.model_id;
        if (typeof modelId !== 'string' || modelId.trim() === '') continue;
        const normalized = modelId.trim();
        if (normalized.endsWith(CONTRIBUTOR_SUFFIX)) {
          contributorVariants.add(normalized.slice(0, -CONTRIBUTOR_SUFFIX.length));
        } else {
          catalogModels.add(normalized);
        }
      }
    }
  } catch {
    // Missing or unreadable catalog cache falls back to reactive recovery.
  }

  const contributorSupportedModels = new Set<string>();
  for (const modelId of contributorVariants) {
    if (catalogModels.has(modelId)) contributorSupportedModels.add(modelId);
  }

  return {
    configuredModelId,
    contributorModeEnabled,
    catalogModels,
    contributorSupportedModels,
  };
}

/**
 * Muse 1.4.x appends `-contributor` to the active Meta model whenever
 * `contributor_mode_enabled` is true, even for catalog models (such as
 * `muse-ember-1.0`) that have no `-contributor` slug on the provider API.
 */
export function museNeedsContributorModeOff(options: {
  readonly modelId?: string | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
}): boolean {
  if (!options.env && !options.homeDir) return false;
  const state = readMuseLocalState({ env: options.env, homeDir: options.homeDir });
  if (!state.contributorModeEnabled) return false;
  const effectiveModelId = options.modelId?.trim() || state.configuredModelId;
  if (!effectiveModelId || !state.catalogModels.has(effectiveModelId)) return false;
  return !state.contributorSupportedModels.has(effectiveModelId);
}

export function resolveMusePromptRetryArgs(params: {
  readonly errorText: string;
  readonly modelId: string | null;
  readonly knownModelIds: ReadonlySet<string>;
  readonly currentArgs: readonly string[];
}): readonly string[] | null {
  const { errorText, modelId, knownModelIds, currentArgs } = params;
  if (!modelId || !knownModelIds.has(modelId)) return null;
  if (currentArgs.includes('--contributor-mode')) return null;

  const match = /\bmodel\s+[`"']([^`"']+)[`"']\s+does not exist or you lack access\b/i.exec(errorText);
  if (!match || match[1]?.trim() !== modelId) return null;

  const nextArgs = [...currentArgs];
  const modelFlagIndex = nextArgs.indexOf('--model');
  if (modelFlagIndex >= 0 && modelFlagIndex + 1 < nextArgs.length) {
    nextArgs[modelFlagIndex + 1] = modelId;
  } else {
    nextArgs.push('--model', modelId);
  }
  nextArgs.push('--contributor-mode', 'off');
  return nextArgs;
}
