/**
 * Which harness packs this build loads.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T4).
 *
 * Packs are compiled in and audited. There is no runtime plugin loader: loading
 * third-party code into a process that holds worktree access would need signature
 * verification, crash isolation, and a permission model, none of which exist yet.
 *
 * ## The explicit pack gate
 *
 * The first three Tier A packs are stable. The environment variable remains a
 * narrow support and development switch for intentionally selecting a subset:
 *
 * ```sh
 * EXEC_HARNESS_PACKS=codex        # enable one
 * EXEC_HARNESS_PACKS=claude_code,codex,pi # enable several
 * EXEC_HARNESS_PACKS=all          # enable everything compiled in
 * # unset                         # enable every stable pack
 * ```
 *
 * An unset variable enables only `stable` packs, so a future half-finished pack
 * cannot expose itself by accident.
 */

import type { AdapterEventSink, HarnessAdapter } from './adapter.js';
import { ANTIGRAVITY_CLI_HARNESS_ID, AntigravityCliAdapter } from './packs/antigravity_cli/index.js';
import { CLAUDE_CODE_HARNESS_ID, ClaudeCodeAdapter } from './packs/claude_code/index.js';
import { CODEX_HARNESS_ID, CodexAdapter } from './packs/codex/index.js';
import { COMMAND_CODE_HARNESS_ID, CommandCodeAdapter } from './packs/command_code/index.js';
import { COPILOT_HARNESS_ID, CopilotAdapter } from './packs/copilot/index.js';
import { GROK_BUILD_HARNESS_ID, GrokBuildAdapter } from './packs/grok_build/index.js';
import { KIMI_CODE_HARNESS_ID, KimiCodeAdapter } from './packs/kimi_code/index.js';
import { OPENCODE_HARNESS_ID, OpenCodeAdapter } from './packs/opencode/index.js';
import { PI_HARNESS_ID, PiAdapter } from './packs/pi/index.js';

/** How far along a pack is, which decides whether the gate must name it. */
export type PackStage = 'stable' | 'development';

export interface PackRegistration {
  readonly harnessId: string;
  readonly stage: PackStage;
  /** Built lazily so an unselected pack costs nothing at boot. */
  readonly create: (emit: AdapterEventSink, options: HarnessHostLaunchOptions) => HarnessAdapter;
}

/**
 * Desktop-owned launch configuration.
 *
 * This deliberately has no command, arguments, or working directory.
 * The Rust host validates and persists only a chosen executable path, then
 * gives it to the matching audited pack at process start.
 */
export interface HarnessHostLaunchOptions {
  readonly executablePaths: Readonly<Record<string, string>>;
  /** Present only in the Harness Host process, never renderer-visible. */
  readonly claudeApiKey?: string;
}

/**
 * Every pack compiled into this build.
 *
 * Tier A is stable now that the workspace selector and real Settings actions
 * are wired. Future packs start as `development` until their full product
 * surface and contract suite are ready.
 */
export const PACK_REGISTRATIONS: readonly PackRegistration[] = [
  {
    harnessId: CLAUDE_CODE_HARNESS_ID,
    stage: 'stable',
    create: (emit, options) => new ClaudeCodeAdapter({
      emit,
      executablePath: options.executablePaths[CLAUDE_CODE_HARNESS_ID],
      apiKey: options.claudeApiKey,
    }),
  },
  {
    harnessId: CODEX_HARNESS_ID,
    stage: 'stable',
    create: (emit, options) => new CodexAdapter({
      emit,
      executablePath: options.executablePaths[CODEX_HARNESS_ID],
    }),
  },
  {
    harnessId: PI_HARNESS_ID,
    stage: 'stable',
    create: (emit, options) => new PiAdapter({
      emit,
      executablePath: options.executablePaths[PI_HARNESS_ID],
    }),
  },
  {
    // Antigravity documents one-shot `agy -p` automation, not a structured
    // interactive protocol. Keep its bounded compatibility path explicitly
    // gated until native smoke tests cover the installed CLI version.
    harnessId: ANTIGRAVITY_CLI_HARNESS_ID,
    stage: 'development',
    create: (emit, options) => new AntigravityCliAdapter({
      emit,
      executablePath: options.executablePaths[ANTIGRAVITY_CLI_HARNESS_ID],
    }),
  },
  {
    // Command Code's documented print mode has no native interactive event
    // stream. This safe plan-mode adapter is deliberately gated until native
    // smoke tests cover the current CLI and its compatibility presentation.
    harnessId: COMMAND_CODE_HARNESS_ID,
    stage: 'development',
    create: (emit, options) => new CommandCodeAdapter({
      emit,
      executablePath: options.executablePaths[COMMAND_CODE_HARNESS_ID],
    }),
  },
  {
    // Copilot's documented ACP server is public preview. Keep the documented
    // stdio implementation behind an explicit gate until vendor smoke tests
    // cover the CLI version this application ships against.
    harnessId: COPILOT_HARNESS_ID,
    stage: 'development',
    create: (emit, options) => new CopilotAdapter({
      emit,
      executablePath: options.executablePaths[COPILOT_HARNESS_ID],
    }),
  },
  {
    // Grok Build documents `grok agent stdio` as an ACP server. Keep this
    // structured implementation gated until its ACP surface is smoke-tested
    // against the vendor version selected for the shipped desktop build.
    harnessId: GROK_BUILD_HARNESS_ID,
    stage: 'development',
    create: (emit, options) => new GrokBuildAdapter({
      emit,
      executablePath: options.executablePaths[GROK_BUILD_HARNESS_ID],
    }),
  },
  {
    // Kimi's documented ACP surface is structured, but remains behind an
    // explicit gate until the adapter's fixture suite and vendor smoke test
    // have both completed.
    harnessId: KIMI_CODE_HARNESS_ID,
    stage: 'development',
    create: (emit, options) => new KimiCodeAdapter({
      emit,
      executablePath: options.executablePaths[KIMI_CODE_HARNESS_ID],
    }),
  },
  {
    // OpenCode's server is a separate loopback HTTP/SSE transport. Keep it
    // development-gated until the real-binary fixture and account smoke tests
    // cover the version this application ships against.
    harnessId: OPENCODE_HARNESS_ID,
    stage: 'development',
    create: (emit, options) => new OpenCodeAdapter({
      emit,
      executablePath: options.executablePaths[OPENCODE_HARNESS_ID],
    }),
  },
];

export const HARNESS_PACKS_ENV = 'EXEC_HARNESS_PACKS';

/**
 * Resolve the gate into the set of pack ids to load.
 *
 * An unknown id is reported rather than ignored: a typo in the gate would
 * otherwise present as "the agent is not installed", sending someone to debug
 * their Codex install instead of their environment variable.
 */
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

/** Instantiate the gated packs. */
export function loadPacks(
  emit: AdapterEventSink,
  registrations: readonly PackRegistration[] = PACK_REGISTRATIONS,
  gate: string | undefined = process.env[HARNESS_PACKS_ENV],
  options: HarnessHostLaunchOptions = { executablePaths: {} },
): { adapters: HarnessAdapter[]; unknown: string[] } {
  const { enabled, unknown } = selectPacks(registrations, gate);
  return { adapters: enabled.map((pack) => pack.create(emit, options)), unknown };
}
