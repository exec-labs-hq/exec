/**
 * Hermes per-model reasoning-effort resolution and ephemeral session config overlay.
 *
 * Hermes ACP (`hermes acp`) resolves `reasoning_config` through `load_config()` ->
 * `resolve_reasoning_config(config, model)` without exposing `thought_level` in ACP
 * `configOptions`. By writing a session-scoped `HERMES_CONFIG_PATH` copy of the user's
 * `~/.hermes/config.yaml` with `agent.reasoning_effort` set, Exec drives Hermes's native
 * reasoning effort per session and per turn without ever mutating `~/.hermes/config.yaml`.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import type { HarnessModel, HarnessModelEffort } from '../../protocol.js';
import { readUserShellEnvVar } from '../../transport/loginShellEnv.js';
import { applyEffortToHermesYaml } from './configYaml.js';

export { applyEffortToHermesYaml };

const KIMI_K3_RE = /(?:^|[^a-z0-9])k3(?:[^a-z0-9]|$)/i;

function toEfforts(ids: readonly string[], defaultId?: string): {
  readonly efforts: HarnessModelEffort[];
  readonly defaultEffort?: string;
} {
  const efforts = ids.map((id) => ({ id }));
  const resolvedDefault = defaultId && ids.includes(defaultId)
    ? defaultId
    : ids.includes('medium')
      ? 'medium'
      : ids[Math.floor((ids.length - 1) / 2)];
  return { efforts, ...(resolvedDefault ? { defaultEffort: resolvedDefault } : {}) };
}

export function hermesEffortsForModel(modelId: string): {
  readonly efforts: HarnessModelEffort[];
  readonly defaultEffort?: string;
} {
  const bare = modelId.trim().toLowerCase().split(':').at(-1)?.split('/').at(-1) ?? '';
  if (!bare) return { efforts: [] };

  // Non-reasoning chat models
  if (
    bare.startsWith('gpt-4o')
    || bare.startsWith('gpt-4.1')
    || bare.startsWith('gpt-4-')
    || bare === 'gpt-4'
    || bare.startsWith('gpt-3.5')
  ) {
    return { efforts: [] };
  }

  // OpenAI / Codex GPT-6 & GPT-5.6 & o-series families (mirrors Hermes agent/reasoning_effort.py)
  if (bare.startsWith('gpt-6.1-sol') || bare.startsWith('gpt-6-astra')) {
    return toEfforts(['low', 'medium', 'high', 'xhigh', 'max'], 'medium');
  }
  if (bare.startsWith('gpt-6-') || bare.includes('gpt-5.6') || bare.startsWith('gpt-daybreak')) {
    return toEfforts(['none', 'low', 'medium', 'high', 'xhigh', 'max'], 'medium');
  }
  if (bare.startsWith('gpt-5') || bare.startsWith('o1') || bare.startsWith('o3') || bare.startsWith('o4')) {
    return toEfforts(['none', 'low', 'medium', 'high', 'xhigh'], 'medium');
  }

  // Anthropic Claude 3.7 / 4.x / 5.x
  if (bare.startsWith('claude-')) {
    if (bare.includes('haiku-4.5') || bare.includes('3-5') || bare.includes('3.5')) {
      return { efforts: [] };
    }
    return toEfforts(['low', 'medium', 'high', 'xhigh', 'max'], 'medium');
  }

  // Google Gemini 2.5 / 3.x / 4.x
  if (bare.startsWith('gemini-4') || bare.startsWith('gemini-3') || bare.startsWith('gemini-2.5')) {
    return toEfforts(['low', 'medium', 'high'], 'medium');
  }

  // Moonshot / Kimi
  if (KIMI_K3_RE.test(bare)) {
    return toEfforts(['low', 'high', 'max'], 'high');
  }
  if (bare.startsWith('kimi-')) {
    return toEfforts(['low', 'medium', 'high'], 'medium');
  }

  // xAI Grok
  if (bare.startsWith('grok-4.6') || bare.startsWith('grok-4.7') || bare.startsWith('grok-5')) {
    return toEfforts(['low', 'medium', 'high', 'xhigh'], 'high');
  }
  if (bare.startsWith('grok-3') || bare.startsWith('grok-4')) {
    return toEfforts(['low', 'medium', 'high'], 'medium');
  }

  // DeepSeek / GLM / Qwen / Muse reasoning models
  if (bare.startsWith('deepseek-r') || bare.startsWith('deepseek-v4') || bare.startsWith('glm-5')) {
    return toEfforts(['low', 'medium', 'high', 'max'], 'medium');
  }
  if (bare.startsWith('muse-')) {
    return toEfforts(['minimal', 'low', 'medium', 'high', 'xhigh'], 'high');
  }

  return toEfforts(['low', 'medium', 'high'], 'medium');
}

const KNOWN_TOKEN_LABELS: Readonly<Record<string, string>> = {
  gpt: 'GPT',
  o1: 'o1',
  o3: 'o3',
  o4: 'o4',
  '4o': '4o',
  ai: 'AI',
  api: 'API',
  cli: 'CLI',
  glm: 'GLM',
  vl: 'VL',
  r1: 'R1',
  v2: 'V2',
  v3: 'V3',
  v4: 'V4',
  k2: 'K2',
  k3: 'K3',
  xhigh: 'XHigh',
};

function parseHermesModelName(model: HarnessModel): { readonly slug: string; readonly provider?: string } {
  const dotParts = model.displayName.split(/\s*[·•]\s*/);
  const providerFromDisplay = dotParts.length >= 2 ? dotParts[0]?.trim() : undefined;
  const rawSlug = (dotParts.length >= 2 ? dotParts.slice(1).join(' ') : model.displayName || model.id).trim();
  const colonIdx = model.id.indexOf(':');
  const idSlug = colonIdx >= 0 ? model.id.slice(colonIdx + 1) : model.id;
  const slug = rawSlug.includes(':') ? idSlug : rawSlug;
  return { slug, ...(providerFromDisplay ? { provider: providerFromDisplay } : {}) };
}

export function formatHermesModelDisplayName(rawSlug: string): string {
  const slashIdx = rawSlug.lastIndexOf('/');
  const clean = (slashIdx >= 0 ? rawSlug.slice(slashIdx + 1) : rawSlug).trim();
  if (!clean) return rawSlug;
  const gptMatch = /^gpt-(\d+(?:\.\d+)?[a-z]?)(?:-(.+))?$/i.exec(clean);
  if (gptMatch) {
    const ver = gptMatch[1]!;
    const rest = gptMatch[2];
    if (!rest) return `GPT-${ver}`;
    const suffix = rest
      .split(/[-_]+/)
      .filter(Boolean)
      .map((part) => KNOWN_TOKEN_LABELS[part.toLowerCase()] ?? `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
      .join(' ');
    return `GPT-${ver} ${suffix}`;
  }
  return clean
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => KNOWN_TOKEN_LABELS[part.toLowerCase()] ?? `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(' ');
}

export function enrichHermesModelsWithEfforts(models: readonly HarnessModel[]): HarnessModel[] {
  const parsed = models.map((model) => ({ model, ...parseHermesModelName(model) }));
  const counts = new Map<string, number>();
  for (const entry of parsed) {
    const title = formatHermesModelDisplayName(entry.slug);
    counts.set(title, (counts.get(title) ?? 0) + 1);
  }
  return parsed.map(({ model, slug, provider }) => {
    const baseTitle = formatHermesModelDisplayName(slug);
    const cleanProvider = provider?.replace(/\s+API$/i, '').trim();
    const displayName = (counts.get(baseTitle) ?? 0) > 1 && cleanProvider
      ? `${baseTitle} (${cleanProvider})`
      : baseTitle;
    const derived = model.efforts && model.efforts.length > 0 ? null : hermesEffortsForModel(model.id);
    return {
      ...model,
      displayName,
      ...(derived && derived.efforts.length > 0
        ? {
          efforts: derived.efforts,
          ...(derived.defaultEffort ? { defaultEffort: derived.defaultEffort } : {}),
        }
        : {}),
    };
  });
}

export interface HermesConfigOverlay {
  readonly configPath: string;
  readonly setEffort: (effort: string) => void;
  readonly cleanup: () => void;
}

export function createHermesSessionConfigOverlay(
  sourceEnv?: Readonly<Record<string, string | undefined>>,
  initialEffort?: string | null,
): HermesConfigOverlay {
  const hermesHome = readUserShellEnvVar('HERMES_HOME', sourceEnv) ?? join(sourceEnv?.HOME ?? homedir(), '.hermes');
  const userConfigPath = readUserShellEnvVar('HERMES_CONFIG_PATH', sourceEnv) ?? join(hermesHome, 'config.yaml');
  const baseYaml = existsSync(userConfigPath) ? readFileSync(userConfigPath, 'utf8') : '';
  const parentDir = join(tmpdir(), 'exec-hermes-cfg');
  mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(parentDir, 'sess-'));
  const configPath = join(dir, 'config.yaml');
  const writeOverlay = (effort: string | null | undefined) => {
    const content = effort ? applyEffortToHermesYaml(baseYaml, effort) : baseYaml;
    writeFileSync(configPath, content, { encoding: 'utf8', mode: 0o600 });
  };
  writeOverlay(initialEffort);
  return {
    configPath,
    setEffort: (effort: string) => writeOverlay(effort),
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort temp cleanup.
      }
    },
  };
}
