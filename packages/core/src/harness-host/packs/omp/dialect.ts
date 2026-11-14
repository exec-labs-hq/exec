/**
 * OMP ACP dialect: sets `PI_NO_PTY=1`, forwards provider keys from login shell,
 * uses fast zero-tool flags for `tool_free_output` runs without activating OMP's
 * markdown-drafting Plan mode, and converts synthetic OMP API error text into
 * structured failures.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import type * as acp from '@agentclientprotocol/sdk';

import { readUserShellEnvVar } from '../../transport/loginShellEnv.js';
import { selectNonInteractiveAuthMethod, type AcpDialect, type AcpResolvedChildEnv } from '../acp/acpDialect.js';

export const OMP_PROVIDER_ENV_KEYS = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'OPENROUTER_API_KEY',
  'XAI_API_KEY',
  'GROQ_API_KEY',
  'MISTRAL_API_KEY',
  'DEEPSEEK_API_KEY',
  'MOONSHOT_API_KEY',
  'ZAI_API_KEY',
  'CEREBRAS_API_KEY',
  'TOGETHER_API_KEY',
  'FIREWORKS_API_KEY',
  'PERPLEXITY_API_KEY',
  'COPILOT_GITHUB_TOKEN',
  'GITHUB_TOKEN',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'VERTEXAI_PROJECT',
] as const;

export const OMP_TOOL_FREE_ACP_ARGS = [
  '--no-tools',
  '--no-skills',
  '--no-rules',
  '--no-context-files',
  '--no-lsp',
  '--no-extensions',
  'acp',
] as const;

function stripOmpTimingTrailers(text: string, exitCode: number | undefined, timed: boolean): string {
  let cleaned = timed ? text.replace(/\n\nWall time: \d+(?:\.\d+)? seconds$/u, '') : text;
  if (exitCode !== undefined) {
    cleaned = cleaned.replace(new RegExp(`\\n\\nCommand exited with code ${exitCode}$`, 'u'), '');
  }
  return cleaned;
}

function normalizeOmpToolUpdate(update: acp.ToolCallUpdate): acp.ToolCallUpdate {
  const first = update.content?.[0];
  const echo = first?.type === 'content' && first.content.type === 'text' ? first.content.text : undefined;
  if (!echo?.startsWith('$ ')) return update;

  const raw = update.rawOutput;
  const rawRecord = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
  if (
    rawRecord
    && (
      ['exitCode', 'exit_code', 'stdout', 'stderr', 'output_for_prompt'].some(
        (key) => rawRecord[key] !== undefined,
      )
      || rawRecord.signal != null
      || rawRecord.timed_out === true
    )
  ) {
    return update;
  }

  const rawBlocks = rawRecord && Array.isArray(rawRecord.content) ? rawRecord.content : null;
  const texts: string[] = [];
  if (rawBlocks) {
    for (const entry of rawBlocks) {
      if (entry && typeof entry === 'object' && 'type' in entry && entry.type === 'text' && 'text' in entry && typeof entry.text === 'string') {
        texts.push(entry.text);
      }
    }
  }
  if (texts.includes(echo)) return update;

  const filteredContent = (update.content ?? []).slice(1).filter((block) => {
    const text = block?.type === 'content' && block.content.type === 'text' ? block.content.text : undefined;
    return text === undefined || !texts.includes(text);
  });

  if (!rawRecord || !rawBlocks) {
    return { ...update, content: filteredContent };
  }

  const details = rawRecord.details && typeof rawRecord.details === 'object' && !Array.isArray(rawRecord.details)
    ? (rawRecord.details as Record<string, unknown>)
    : undefined;
  const rawExit = details?.exitCode;
  const detailsExitCode = typeof rawExit === 'number' && Number.isSafeInteger(rawExit) ? rawExit : undefined;
  const timed = typeof details?.wallTimeMs === 'number';
  const stdout = stripOmpTimingTrailers(texts.join('\n'), detailsExitCode, timed);
  const inputRecord = update.rawInput && typeof update.rawInput === 'object' && !Array.isArray(update.rawInput)
    ? (update.rawInput as Record<string, unknown>)
    : undefined;
  const exitCode = detailsExitCode ?? (
    update.status === 'completed'
    && timed
    && details?.timedOut !== true
    && (details?.signal === undefined || details?.signal === null)
    && details?.async === undefined
    && details?.service === undefined
    && inputRecord?.async !== true
      ? 0
      : undefined
  );

  return {
    ...update,
    content: filteredContent,
    rawOutput: {
      stdout,
      ...(exitCode !== undefined ? { exitCode } : {}),
    },
  };
}

export function extractOmpSyntheticTurnError(chunkText: string): string | null {
  const trimmed = chunkText.trim();
  if (!trimmed || trimmed.length > 2_000) return null;
  const isProviderApiError =
    /^(?:[A-Za-z0-9_.-]+\s+){0,3}API error\s*\(\d{3}\)\s*:/i.test(trimmed)
    || /^(?:No API key found|Missing API key|Authentication failed for|Provider authentication failed)\b/i.test(trimmed);
  if (!isProviderApiError) return null;
  return trimmed
    .split(/\r?\n/)
    .filter((line) => !/^\s*raw-http-request=/i.test(line))
    .join(' ')
    .trim();
}

function resolveOmpChildEnvironment(
  sourceEnv?: Readonly<Record<string, string | undefined>>,
): AcpResolvedChildEnv {
  const home = sourceEnv?.HOME ?? homedir();
  const extraEnv: Record<string, string> = {
    PI_NO_PTY: '1',
    PI_CODING_AGENT_DIR: sourceEnv?.PI_CODING_AGENT_DIR ?? join(home, '.omp', 'agent'),
  };
  for (const key of OMP_PROVIDER_ENV_KEYS) {
    const val = readUserShellEnvVar(key, sourceEnv);
    if (val) extraEnv[key] = val;
  }
  return { extraEnv };
}

export const OMP_ACP_DIALECT: AcpDialect = {
  extraEnv: { PI_NO_PTY: '1' },
  emptyCatalogNeedsSignIn: true,
  toolFreeLaunchArgs: OMP_TOOL_FREE_ACP_ARGS,
  toolFreeLaunchEnforcesReadOnly: true,
  skipPlanModeWhenToolFree: true,
  extractSyntheticTurnError: extractOmpSyntheticTurnError,
  resolveChildEnvironment: resolveOmpChildEnvironment,
  selectAuthMethod: (authMethods) => selectNonInteractiveAuthMethod(authMethods, ['agent'], false),
  normalizeToolUpdate: normalizeOmpToolUpdate,
};
