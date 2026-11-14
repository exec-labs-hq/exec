/**
 * Plan-aware GitHub Copilot model and reasoning-effort discovery.
 *
 * Copilot CLI 1.0.x serves ACP conversations without listing `model` or `thought_level`
 * in `session/new` `configOptions`, while honoring `--model <id>` and `--reasoning-effort <level>`
 * at launch. Querying GitHub Copilot's official `/models` catalog with the user's own GitHub
 * credential yields:
 * - On Free plan (`model_picker_enabled: false` on individual tiers): `Auto` (guaranteed to work).
 * - On Paid / Pro / Enterprise plans (`model_picker_enabled: true` & `policy.state !== 'disabled'`):
 *   `Auto` plus every entitled model and its exact `capabilities.supports.reasoning_effort` ladder.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

import type { HarnessModel, HarnessModelEffort } from '../../protocol.js';
import { augmentedCliPath, readUserShellEnvVar } from '../../transport/loginShellEnv.js';

const COPILOT_MODELS_URL = 'https://api.githubcopilot.com/models';
const CHAT_ENDPOINTS: Readonly<Record<string, true>> = {
  '/chat/completions': true,
  '/responses': true,
  '/v1/messages': true,
};
const CACHE_TTL_MS = 5 * 60_000;

const CopilotModelItemSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  vendor: z.string().optional(),
  model_picker_enabled: z.boolean().optional(),
  supported_endpoints: z.array(z.string()).optional(),
  policy: z.object({ state: z.string().optional() }).nullable().optional(),
  capabilities: z
    .object({
      type: z.string().optional(),
      supports: z
        .object({
          reasoning_effort: z.array(z.string()).optional(),
        })
        .optional(),
    })
    .nullable()
    .optional(),
});

const CopilotCatalogEnvelopeSchema = z.union([
  z.array(z.unknown()),
  z.object({ data: z.array(z.unknown()) }),
]);

const LocalProviderEntrySchema = z.object({
  id: z.string().optional(),
  model: z.string().optional(),
  name: z.string().optional(),
});

const LocalProvidersSchema = z.union([
  z.array(z.unknown()),
  z.object({ models: z.array(z.unknown()) }),
]);

interface CachedCopilotCatalog {
  readonly keyHash: string;
  readonly expiresAt: number;
  readonly models: readonly HarnessModel[];
}

let catalogCache: CachedCopilotCatalog | null = null;

export const COPILOT_AUTO_MODEL: HarnessModel = {
  id: 'auto',
  displayName: 'Auto',
  isDefault: true,
  description: 'Copilot automatically selects the optimal model included in your plan.',
};

export function resolveCopilotGithubToken(
  sourceEnv?: Readonly<Record<string, string | undefined>>,
): string | null {
  for (const key of ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'] as const) {
    const val = readUserShellEnvVar(key, sourceEnv);
    if (val) return val;
  }
  if (process.env.NODE_TEST_CONTEXT && !sourceEnv) return null;
  try {
    const pathEnv = augmentedCliPath(sourceEnv);
    const token = execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      timeout: 3_000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, ...(pathEnv ? { PATH: pathEnv } : {}) },
    }).trim();
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

export function parseCopilotApiModelsPayload(payload: unknown): HarnessModel[] {
  const envelope = CopilotCatalogEnvelopeSchema.safeParse(payload);
  if (!envelope.success) return [];
  const rawItems = Array.isArray(envelope.data) ? envelope.data : envelope.data.data;

  const result: HarnessModel[] = [];
  const seen = new Set<string>(['auto']);

  for (const raw of rawItems) {
    const parsed = CopilotModelItemSchema.safeParse(raw);
    if (!parsed.success) continue;
    const item = parsed.data;
    const id = item.id.trim();
    if (!id || seen.has(id)) continue;
    if (item.model_picker_enabled !== true) continue;
    if (item.policy?.state === 'disabled') continue;
    if (item.capabilities?.type && item.capabilities.type.toLowerCase() !== 'chat') continue;

    if (item.supported_endpoints && item.supported_endpoints.length > 0) {
      const matchesChat = item.supported_endpoints.some((ep) => CHAT_ENDPOINTS[ep.trim()] === true);
      if (!matchesChat) continue;
    }

    const rawEfforts = item.capabilities?.supports?.reasoning_effort ?? [];
    const efforts: HarnessModelEffort[] = [];
    for (const entry of rawEfforts) {
      const clean = entry.trim().toLowerCase();
      if (clean !== '' && !efforts.some((e) => e.id === clean)) {
        efforts.push({ id: clean });
      }
    }
    const defaultEffort = efforts.find((e) => e.id === 'medium')?.id
      ?? efforts[Math.floor((efforts.length - 1) / 2)]?.id;

    seen.add(id);
    const displayName = item.name?.trim() ? item.name.trim() : id;
    const vendor = item.vendor?.trim() ? item.vendor.trim() : undefined;
    result.push({
      id,
      displayName,
      isDefault: false,
      ...(vendor ? { description: vendor } : {}),
      ...(efforts.length > 0 ? { efforts, ...(defaultEffort ? { defaultEffort } : {}) } : {}),
    });
  }
  return result;
}

function readCopilotLocalProviderModels(sourceEnv?: Readonly<Record<string, string | undefined>>): HarnessModel[] {
  const customPath = readUserShellEnvVar('COPILOT_PROVIDERS_CONFIG', sourceEnv);
  const copilotHome = readUserShellEnvVar('COPILOT_HOME', sourceEnv) ?? join(sourceEnv?.HOME ?? homedir(), '.copilot');
  const filePath = customPath ?? join(copilotHome, 'providers.json');
  if (!existsSync(filePath)) return [];
  try {
    const parsed = LocalProvidersSchema.safeParse(JSON.parse(readFileSync(filePath, 'utf8')));
    if (!parsed.success) return [];
    const entries = Array.isArray(parsed.data) ? parsed.data : parsed.data.models;
    const out: HarnessModel[] = [];
    for (const raw of entries) {
      const entry = LocalProviderEntrySchema.safeParse(raw);
      if (!entry.success) continue;
      const id = (entry.data.id ?? entry.data.model ?? '').trim();
      if (!id) continue;
      const displayName = entry.data.name?.trim() ? entry.data.name.trim() : id;
      out.push({ id, displayName, isDefault: false, description: 'Local / BYOK provider' });
    }
    return out;
  } catch {
    return [];
  }
}

export async function fetchCopilotPlanModels(
  sourceEnv?: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch = fetch,
): Promise<HarnessModel[]> {
  const localModels = readCopilotLocalProviderModels(sourceEnv);
  const token = resolveCopilotGithubToken(sourceEnv);
  if (!token) {
    return [COPILOT_AUTO_MODEL, ...localModels];
  }
  const keyHash = createHash('sha256').update(token).digest('hex');
  const now = Date.now();
  if (catalogCache && catalogCache.keyHash === keyHash && now < catalogCache.expiresAt && fetchImpl === fetch) {
    return [...catalogCache.models];
  }
  try {
    const response = await fetchImpl(COPILOT_MODELS_URL, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Editor-Version': 'vscode/1.104.1',
        'Openai-Intent': 'conversation-edits',
        'User-Agent': 'ExecConsole/1.0',
      },
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      return [COPILOT_AUTO_MODEL, ...localModels];
    }
    const body: unknown = await response.json();
    const apiModels = parseCopilotApiModelsPayload(body);
    const merged = [
      COPILOT_AUTO_MODEL,
      ...apiModels,
      ...localModels.filter((lm) => !apiModels.some((am) => am.id === lm.id)),
    ];
    if (fetchImpl === fetch) {
      catalogCache = { keyHash, expiresAt: now + CACHE_TTL_MS, models: merged };
    }
    return merged;
  } catch {
    return [COPILOT_AUTO_MODEL, ...localModels];
  }
}
