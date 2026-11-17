/**
 * Vendor dialect hooks for ACP-backed managed chat packs.
 *
 * Shared ACP session setup, streaming, permissions, and configuration live in
 * `packs/acp/`. Individual packs supply only their concrete protocol facts and
 * payload normalizations here.
 */

import type * as acp from '@agentclientprotocol/sdk';
import type { AcpClientLike } from './acpConnectionTypes.js';

import type { PlanningEnvironment } from '../../adapter.js';
import type { HarnessCommand, HarnessModel } from '../../protocol.js';
import { augmentedCliPath } from '../../transport/loginShellEnv.js';
import { sessionEnvironmentForChild } from '../../transport/sessionEnvironment.js';

export interface AcpQuestionChoice {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

export interface AcpQuestionPresentation {
  readonly prompt: string;
  readonly choices?: readonly AcpQuestionChoice[];
  readonly resolveReply: (response: Record<string, unknown>) => acp.RequestPermissionResponse;
}

export interface AcpResolvedChildEnv {
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly scrubEnvKeys?: readonly string[];
  readonly setEffort?: (effort: string) => void;
  readonly cleanup?: () => void;
}

export interface AcpLaunchArgsContext {
  readonly baseArgs: readonly string[];
  readonly modelId?: string | null;
  readonly effort?: string | null;
  readonly nativeSessionId?: string | null;
  readonly toolFree?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface AcpPromptRetryContext {
  readonly errorText: string;
  readonly modelId: string | null;
  readonly knownModelIds: ReadonlySet<string>;
  readonly currentArgs: readonly string[];
}
export interface AcpModelEnrichmentContext {
  readonly selectedModelId: string | null;
  readonly thoughtConfigId: string | null;
  readonly fallbackEffortModelIds?: ReadonlySet<string>;
  readonly hasLaunchEffortSetter: boolean;
}

export interface AcpDialect {
  /** Optional native-session cleanup before the ACP client and physical child close. */
  readonly beforeCloseSession?: (client: AcpClientLike, nativeSessionId: string) => Promise<void>;
  /** Installed Copilot accepts only HTTP/SSE descriptors over ACP. Core owns its stdio tools. */
  readonly requiresHttpMcp?: true;
  /** Set only for a verified launch configuration that prevents native file mutations. */
  readonly readOnlyLaunchEnforced?: true;
  readonly toolFreeLaunchEnforcesReadOnly?: true;
  readonly scrubEnvKeys?: readonly string[];
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly resolveChildEnvironment?: (
    sourceEnv?: Readonly<Record<string, string | undefined>>,
    initialEffort?: string | null,
  ) => AcpResolvedChildEnv;
  readonly resolveLaunchArgs?: (context: AcpLaunchArgsContext) => readonly string[];
  readonly resolvePromptRetryArgs?: (context: AcpPromptRetryContext) => readonly string[] | null;
  readonly launchesWithModel?: true;
  readonly toolFreeLaunchArgs?: readonly string[];
  readonly skipPlanModeWhenToolFree?: true;
  readonly extractSyntheticTurnError?: (chunkText: string) => string | null;
  readonly selectAuthMethod?: (
    authMethods: readonly acp.AuthMethod[],
    env: NodeJS.ProcessEnv,
  ) => string | undefined;
  readonly normalizeToolUpdate?: (update: acp.ToolCallUpdate) => acp.ToolCallUpdate;
  readonly filterTextChunk?: (text: string, hasPriorAssistantText: boolean) => string | null;
  readonly emptyCatalogNeedsSignIn?: true;
  readonly questionFromPermission?: (
    request: acp.RequestPermissionRequest,
  ) => AcpQuestionPresentation | undefined;
  readonly permissionSummary?: (request: acp.RequestPermissionRequest) => string | undefined;
  readonly extractInitModels?: (init: acp.InitializeResponse | null) => HarnessModel[];
  readonly enrichModels?: (models: readonly HarnessModel[], context?: AcpModelEnrichmentContext) => HarnessModel[];
  readonly supplementModels?: (
    sourceEnv?: Readonly<Record<string, string | undefined>>,
  ) => Promise<readonly HarnessModel[]>;
  readonly extractInitCommands?: (
    init: acp.InitializeResponse | null,
    harnessId: string,
  ) => HarnessCommand[];
  readonly resumePreference?: 'resume' | 'load';
  readonly withheldCommands?: readonly string[];
}

export const DEFAULT_ACP_DIALECT: AcpDialect = {};

/** Interactive terminal/browser OAuth methods hang headless ACP startup; never select them. */
export function isTerminalAuthMethod(method: acp.AuthMethod): boolean {
  return 'type' in method && method.type === 'terminal';
}

export function selectNonInteractiveAuthMethod(
  authMethods: readonly acp.AuthMethod[],
  preferredIds: readonly string[] = [],
  allowFallbackFirst = false,
): string | undefined {
  const candidates = authMethods.filter((method) => !isTerminalAuthMethod(method));
  for (const preferred of preferredIds) {
    const match = candidates.find((candidate) => candidate.id === preferred);
    if (match) return match.id;
  }
  return allowFallbackFirst ? candidates[0]?.id : undefined;
}

export function buildAcpChildEnvironment(
  planning: PlanningEnvironment | undefined,
  dialect?: AcpDialect,
  sourceEnv?: Readonly<Record<string, string | undefined>>,
  initialEffort?: string | null,
): {
  env: Record<string, string> | undefined;
  scrubEnvKeys?: readonly string[];
  setEffort?: (effort: string) => void;
  cleanup?: () => void;
} {
  const merged: Record<string, string> = {};
  if (sourceEnv) {
    for (const [key, value] of Object.entries(sourceEnv)) {
      if (value !== undefined) merged[key] = value;
    }
  } else {
    const cliPath = augmentedCliPath();
    if (cliPath) merged.PATH = cliPath;
  }
  const planningEnv = sessionEnvironmentForChild(planning);
  if (planningEnv) Object.assign(merged, planningEnv);
  if (dialect?.extraEnv) Object.assign(merged, dialect.extraEnv);
  const dynamic = dialect?.resolveChildEnvironment?.(sourceEnv, initialEffort);
  if (dynamic?.extraEnv) Object.assign(merged, dynamic.extraEnv);
  const scrubKeys = Array.from(
    new Set([...(dialect?.scrubEnvKeys ?? []), ...(dynamic?.scrubEnvKeys ?? [])]),
  );
  for (const key of scrubKeys) delete merged[key];
  return {
    env: Object.keys(merged).length > 0 ? merged : undefined,
    ...(scrubKeys.length > 0 ? { scrubEnvKeys: scrubKeys } : {}),
    ...(dynamic?.setEffort ? { setEffort: dynamic.setEffort } : {}),
    ...(dynamic?.cleanup ? { cleanup: dynamic.cleanup } : {}),
  };
}

const MAX_ACP_COMMANDS = 100;
const MAX_COMMAND_DESCRIPTION_CHARS = 72;
const MAX_COMMAND_HINT_CHARS = 32;
const MAX_COMMANDS_JSON_BYTES = 14_500;

function boundCommandText(value: string | undefined | null, maxChars: number): string | undefined {
  if (!value) return undefined;
  const singleLine = value.replace(/\s+/g, ' ').trim();
  if (!singleLine) return undefined;
  return singleLine.length <= maxChars ? singleLine : `${singleLine.slice(0, maxChars - 1).trimEnd()}…`;
}

export function commandsFromAcp(
  harnessId: string,
  commands: readonly acp.AvailableCommand[],
  withheld: readonly string[] = [],
): HarnessCommand[] {
  const blocked = new Set(withheld.map((entry) => entry.replace(/^\//, '')));
  const accepted: HarnessCommand[] = [];
  let usedBytes = 36;
  for (const command of commands) {
    if (accepted.length >= MAX_ACP_COMMANDS) break;
    const bare = command.name.replace(/^\//, '');
    if (bare === '' || blocked.has(bare)) continue;
    const slash = command.name.startsWith('/') ? command.name : `/${command.name}`;
    const description = boundCommandText(command.description, MAX_COMMAND_DESCRIPTION_CHARS);
    const argumentHint = boundCommandText(command.input?.hint, MAX_COMMAND_HINT_CHARS);
    const item: HarnessCommand = {
      id: `${harnessId}:${bare}`,
      slash,
      title: slash,
      ...(description ? { description } : {}),
      ...(argumentHint ? { argumentHint } : {}),
      executable: true,
    };
    const itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
    if (usedBytes + itemBytes > MAX_COMMANDS_JSON_BYTES) break;
    usedBytes += itemBytes;
    accepted.push(item);
  }
  return accepted;
}
