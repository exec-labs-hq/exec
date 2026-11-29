/**
 * Which harness packs this build loads.
 *
 * All 12 chat-capable coding agents are compiled as `stable` Managed Chat packs.
 * `EXEC_HARNESS_PACKS` remains supported to restrict or select individual packs
 * during targeted test runs.
 */

import type {
  AdapterEventSink,
  FlowControlledAdapterEventSink,
  HarnessAdapter,
} from './adapter.js';
import type { ArtifactContentClient } from './transcriptV2.js';
import { ANTIGRAVITY_CLI_HARNESS_ID, AntigravityCliAdapter } from './packs/antigravity_cli/index.js';
import {
  CLAUDE_CODE_HARNESS_ID,
  ClaudeCodeAdapter,
  validateClaudeBaseUrl,
} from './packs/claude_code/index.js';
import { CODEX_HARNESS_ID, CodexAdapter } from './packs/codex/index.js';
import { COPILOT_HARNESS_ID, CopilotAdapter } from './packs/copilot/index.js';
import { CURSOR_HARNESS_ID, CursorAdapter } from './packs/cursor/index.js';
import { GROK_BUILD_HARNESS_ID, GrokBuildAdapter } from './packs/grok_build/index.js';
import { HERMES_HARNESS_ID, HermesAdapter } from './packs/hermes/index.js';
import { KIMI_CODE_HARNESS_ID, KimiCodeAdapter } from './packs/kimi_code/index.js';
import { MUSE_CODE_HARNESS_ID, MuseCodeAdapter } from './packs/muse_code/index.js';
import { OMP_HARNESS_ID, OmpAdapter } from './packs/omp/index.js';
import { OPENCODE_HARNESS_ID, OpenCodeAdapter } from './packs/opencode/index.js';
import { PI_HARNESS_ID, PiAdapter } from './packs/pi/index.js';

export type PackStage = 'stable' | 'development';

export interface PackRegistration {
  readonly harnessId: string;
  readonly stage: PackStage;
  readonly browserControl?: 'supported' | 'unsupported';
  readonly installationUrl: string;
  readonly create: (
    emit: AdapterEventSink,
    options: HarnessHostLaunchOptions,
    emitV2?: FlowControlledAdapterEventSink,
    content?: ArtifactContentClient,
  ) => HarnessAdapter;
}

export interface HarnessHostLaunchOptions {
  readonly executablePaths: Readonly<Record<string, string>>;
  readonly claudeApiKey?: string;
  readonly claudeBaseUrl?: string;
}

export const PACK_REGISTRATIONS: readonly PackRegistration[] = [
  {
    harnessId: CLAUDE_CODE_HARNESS_ID,
    stage: 'stable',
    browserControl: 'supported',
    installationUrl: 'https://docs.anthropic.com/en/docs/claude-code/getting-started',
    create: (emit, options, emitV2, content) => new ClaudeCodeAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[CLAUDE_CODE_HARNESS_ID],
      apiKey: options.claudeApiKey,
      baseUrl: options.claudeBaseUrl,
    }),
  },
  {
    harnessId: CODEX_HARNESS_ID,
    stage: 'stable',
    browserControl: 'supported',
    installationUrl: 'https://help.openai.com/en/articles/11096431',
    create: (emit, options, emitV2, content) => new CodexAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[CODEX_HARNESS_ID],
    }),
  },
  {
    harnessId: PI_HARNESS_ID,
    stage: 'stable',
    browserControl: 'unsupported',
    installationUrl: 'https://pi.dev/docs/latest/quickstart',
    create: (emit, options, emitV2, content) => new PiAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[PI_HARNESS_ID],
    }),
  },
  {
    harnessId: OPENCODE_HARNESS_ID,
    stage: 'stable',
    browserControl: 'supported',
    installationUrl: 'https://opencode.ai/v2/docs',
    create: (emit, options, emitV2, content) => new OpenCodeAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[OPENCODE_HARNESS_ID],
    }),
  },
  {
    harnessId: COPILOT_HARNESS_ID,
    stage: 'stable',
    browserControl: 'supported',
    installationUrl: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli',
    create: (emit, options, emitV2, content) => new CopilotAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[COPILOT_HARNESS_ID],
    }),
  },
  {
    harnessId: KIMI_CODE_HARNESS_ID,
    stage: 'stable',
    browserControl: 'supported',
    installationUrl: 'https://www.kimi.com/code/docs/kimi-code-cli/guides/getting-started.html',
    create: (emit, options, emitV2, content) => new KimiCodeAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[KIMI_CODE_HARNESS_ID],
    }),
  },
  {
    harnessId: GROK_BUILD_HARNESS_ID,
    stage: 'stable',
    browserControl: 'supported',
    installationUrl: 'https://docs.x.ai/build/overview',
    create: (emit, options, emitV2, content) => new GrokBuildAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[GROK_BUILD_HARNESS_ID],
    }),
  },
  {
    harnessId: ANTIGRAVITY_CLI_HARNESS_ID,
    stage: 'stable',
    browserControl: 'supported',
    installationUrl: 'https://antigravity.google/docs/getting-started?tab=cli',
    create: (emit, options, emitV2, content) => new AntigravityCliAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[ANTIGRAVITY_CLI_HARNESS_ID],
    }),
  },
  {
    harnessId: CURSOR_HARNESS_ID,
    stage: 'stable',
    browserControl: 'supported',
    installationUrl: 'https://docs.cursor.com/en/cli/overview',
    create: (emit, options, emitV2, content) => new CursorAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[CURSOR_HARNESS_ID],
    }),
  },
  {
    harnessId: MUSE_CODE_HARNESS_ID,
    stage: 'stable',
    browserControl: 'supported',
    installationUrl: 'https://dev.meta.ai/docs/muse-code',
    create: (emit, options, emitV2, content) => new MuseCodeAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[MUSE_CODE_HARNESS_ID],
    }),
  },
  {
    harnessId: HERMES_HARNESS_ID,
    stage: 'stable',
    browserControl: 'supported',
    installationUrl: 'https://hermes-agent.nousresearch.com/docs/user-guide/cli',
    create: (emit, options, emitV2, content) => new HermesAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[HERMES_HARNESS_ID],
    }),
  },
  {
    harnessId: OMP_HARNESS_ID,
    stage: 'stable',
    browserControl: 'supported',
    installationUrl: 'https://omp.sh',
    create: (emit, options, emitV2, content) => new OmpAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[OMP_HARNESS_ID],
    }),
  },
];

export const HARNESS_PACKS_ENV = 'EXEC_HARNESS_PACKS';

export function selectPacks(
  registrations: readonly PackRegistration[] = PACK_REGISTRATIONS,
  gate: string | undefined = process.env[HARNESS_PACKS_ENV],
): { enabled: PackRegistration[]; unknown: string[] } {
  const requested = (gate ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== '');

  if (requested.length === 0) {
    return { enabled: registrations.filter((pack) => pack.stage === 'stable'), unknown: [] };
  }
  if (requested.includes('all')) {
    return { enabled: [...registrations], unknown: [] };
  }
  const known = new Set(registrations.map((pack) => pack.harnessId));
  return {
    enabled: registrations.filter((pack) => requested.includes(pack.harnessId)),
    unknown: requested.filter((id) => !known.has(id)),
  };
}

export function loadPacks(
  emit: AdapterEventSink,
  registrations: readonly PackRegistration[] = PACK_REGISTRATIONS,
  gate: string | undefined = process.env[HARNESS_PACKS_ENV],
  options: HarnessHostLaunchOptions = { executablePaths: {} },
  emitV2?: FlowControlledAdapterEventSink,
  content?: ArtifactContentClient,
): {
  adapters: HarnessAdapter[];
  installationUrls: Readonly<Record<string, string>>;
  unknown: string[];
} {
  const { enabled, unknown } = selectPacks(registrations, gate);
  return {
    adapters: enabled.map((pack) => pack.create(emit, options, emitV2, content)),
    installationUrls: Object.fromEntries(
      enabled.map((pack) => [pack.harnessId, pack.installationUrl]),
    ),
    unknown,
  };
}

function parseExecutablePaths(raw: string | undefined): Readonly<Record<string, string>> {
  if (!raw || raw.length > 16 * 1024) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(
        ([id, path]) =>
          id.length > 0 && id.length <= 128 && typeof path === 'string' && path.length > 0 && path.length <= 4_096,
      ),
    );
  } catch {
    return {};
  }
}

/** Read bounded executable paths and scoped Claude credentials supplied by execd. */
export function readLaunchOptions(
  source: Readonly<Record<string, string | undefined>> = process.env,
): HarnessHostLaunchOptions {
  const claudeApiKey = source.EXEC_HARNESS_CLAUDE_API_KEY;
  const claudeBaseUrl = validateClaudeBaseUrl(source.EXEC_HARNESS_CLAUDE_BASE_URL);
  return {
    executablePaths: parseExecutablePaths(source.EXEC_HARNESS_EXECUTABLES_JSON),
    ...(claudeApiKey && claudeApiKey.length <= 16 * 1024 && ![...claudeApiKey].some((ch) => {
      const code = ch.charCodeAt(0);
      return code <= 0x1f || code === 0x7f;
    })
      ? { claudeApiKey }
      : {}),
    ...(claudeBaseUrl ? { claudeBaseUrl } : {}),
  };
}
