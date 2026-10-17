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
 * Every shipped pack is stable. The environment variable remains a
 * narrow support and development switch for intentionally selecting a subset:
 *
 * ```sh
 * EXEC_HARNESS_PACKS=codex        # enable one
 * EXEC_HARNESS_PACKS=claude_code,codex,pi # enable several
 * EXEC_HARNESS_PACKS=all          # enable everything compiled in
 * # unset                         # enable every stable pack
 * ```
 *
 * An unset variable enables every released pack. A future unfinished pack must
 * remain in `development` until its implementation and release evidence exist.
 */

import type {
  AdapterEventSink,
  FlowControlledAdapterEventSink,
  HarnessAdapter,
} from './adapter.js';
import type { ArtifactContentClient } from './transcriptV2.js';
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
  readonly browserControl?: 'supported' | 'unsupported';
  /** Official vendor-owned installation or getting-started page. */
  readonly installationUrl: string;
  /** Built lazily so an unselected pack costs nothing at boot. */
  readonly create: (
    emit: AdapterEventSink,
    options: HarnessHostLaunchOptions,
    emitV2?: FlowControlledAdapterEventSink,
    content?: ArtifactContentClient,
  ) => HarnessAdapter;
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
 *
 * ## Stage also encodes the chat/terminal split
 *
 * Feature `2026-09-07-chat-and-terminal-agents` limits the chat experience to
 * Claude Code, Codex, Pi, and OpenCode. The five packs that used to be chat
 * agents - Copilot, Kimi Code, Command Code, Grok Build, Antigravity - are now
 * Terminal agents and are marked `development` here.
 *
 * `development` is deliberately not the same as deleted. Their adapters stay
 * compiled so a saved conversation from before the change still opens and still
 * renders with its cached labels. What changes is that the default gate no
 * longer loads them, so they cannot be started as a new chat.
 *
 * Each of them has a curated Terminal agent descriptor in
 * `src-tauri/src/terminal_agents.rs` carrying the same `executable_key`, so a
 * path the person chose while it was a chat harness still applies. Nobody loses
 * an agent, a transcript, or a setting in this move.
 */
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
    // Antigravity documents one-shot `agy -p` automation rather than a
    // structured interactive protocol, so it uses the bounded batch mapper.
    harnessId: ANTIGRAVITY_CLI_HARNESS_ID,
    // Demoted to a Terminal agent by feature
    // 2026-09-07-chat-and-terminal-agents. The pack stays compiled so saved
    // conversations keep rendering, but it is never offered as a chat choice.
    stage: 'development',
    browserControl: 'supported',
    installationUrl: 'https://antigravity.google/docs/cli-getting-started',
    create: (emit, options, emitV2, content) => new AntigravityCliAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[ANTIGRAVITY_CLI_HARNESS_ID],
    }),
  },
  {
    // Command Code's print mode has no native interactive event stream, so it
    // uses the same bounded batch mapper with its own launch descriptor.
    harnessId: COMMAND_CODE_HARNESS_ID,
    // Demoted to a Terminal agent by feature
    // 2026-09-07-chat-and-terminal-agents. The pack stays compiled so saved
    // conversations keep rendering, but it is never offered as a chat choice.
    stage: 'development',
    browserControl: 'supported',
    installationUrl: 'https://commandcode.ai/docs/quickstart',
    create: (emit, options, emitV2, content) => new CommandCodeAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[COMMAND_CODE_HARNESS_ID],
    }),
  },
  {
    // Copilot's ACP server remains isolated behind its concrete descriptor even
    // though transcript projection is shared with the other ACP harnesses.
    harnessId: COPILOT_HARNESS_ID,
    // Demoted to a Terminal agent by feature
    // 2026-09-07-chat-and-terminal-agents. The pack stays compiled so saved
    // conversations keep rendering, but it is never offered as a chat choice.
    stage: 'development',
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
    // Grok Build documents `grok agent stdio` as an ACP server and shares only
    // the protocol-family transcript mapper.
    harnessId: GROK_BUILD_HARNESS_ID,
    // Demoted to a Terminal agent by feature
    // 2026-09-07-chat-and-terminal-agents. The pack stays compiled so saved
    // conversations keep rendering, but it is never offered as a chat choice.
    stage: 'development',
    browserControl: 'supported',
    installationUrl: 'https://x.ai/news/grok-build-cli',
    create: (emit, options, emitV2, content) => new GrokBuildAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[GROK_BUILD_HARNESS_ID],
    }),
  },
  {
    // Kimi's structured ACP surface keeps its own capabilities and launch
    // descriptor while sharing the protocol-family transcript mapper.
    harnessId: KIMI_CODE_HARNESS_ID,
    // Demoted to a Terminal agent by feature
    // 2026-09-07-chat-and-terminal-agents. The pack stays compiled so saved
    // conversations keep rendering, but it is never offered as a chat choice.
    stage: 'development',
    browserControl: 'supported',
    installationUrl: 'https://www.kimi.com/help/kimi-code/cli-getting-started',
    create: (emit, options, emitV2, content) => new KimiCodeAdapter({
      emit,
      emitV2,
      content,
      executablePath: options.executablePaths[KIMI_CODE_HARNESS_ID],
    }),
  },
  {
    // OpenCode uses its separate bounded loopback HTTP/SSE transport.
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
