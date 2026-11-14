/**
 * Antigravity ACP dialect: `interaction_*` questions, `agy.security.warning` metadata,
 * command tool field normalization, and `session/resume` preference.
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type * as acp from '@agentclientprotocol/sdk';

import { readUserShellEnvVar } from '../../transport/loginShellEnv.js';
import type { AcpDialect, AcpQuestionPresentation, AcpResolvedChildEnv } from '../acp/acpDialect.js';

function questionFromAntigravityPermission(
  request: acp.RequestPermissionRequest,
): AcpQuestionPresentation | undefined {
  if (!request.toolCall.toolCallId.startsWith('interaction_')) return undefined;
  const choices = request.options.map((option) => ({
    id: option.optionId,
    label: option.name,
  }));
  return {
    prompt: request.toolCall.title ?? 'Antigravity has a question',
    choices,
    resolveReply: (response) => {
      if (response.allow === false || response.cancelled === true) {
        return { outcome: { outcome: 'cancelled' } };
      }
      const rawCandidate = response.answer ?? response.decision ?? response.optionId;
      if (typeof rawCandidate !== 'string' || rawCandidate.trim() === '') {
        return { outcome: { outcome: 'cancelled' } };
      }
      const trimmed = rawCandidate.trim();
      const matched = request.options.find(
        (opt) => opt.optionId === rawCandidate || opt.name === rawCandidate
          || opt.optionId === trimmed || opt.name.trim() === trimmed,
      );
      return matched
        ? { outcome: { outcome: 'selected', optionId: matched.optionId } }
        : { outcome: { outcome: 'cancelled' } };
    },
  };
}

function extractAntigravityWarning(request: acp.RequestPermissionRequest): string | undefined {
  for (const option of request.options) {
    const meta = option._meta;
    if (!meta || typeof meta !== 'object' || Array.isArray(meta) || !('agy.security.warning' in meta)) {
      continue;
    }
    const warning = meta['agy.security.warning'];
    if (!warning || typeof warning !== 'object' || Array.isArray(warning)) continue;
    const record = warning as Record<string, unknown>;
    const message = typeof record.message === 'string' && record.message.trim() !== ''
      ? record.message.trim()
      : typeof record.title === 'string' && record.title.trim() !== ''
        ? record.title.trim()
        : undefined;
    if (message) {
      return request.toolCall.title ? `${request.toolCall.title} - ${message}` : message;
    }
  }
  return undefined;
}

function readStringField(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string') return val;
  }
  return undefined;
}

function normalizeAntigravityToolUpdate(update: acp.ToolCallUpdate): acp.ToolCallUpdate {
  let normalizedInput: Record<string, unknown> | undefined;
  if (update.rawInput && typeof update.rawInput === 'object' && !Array.isArray(update.rawInput)) {
    const inputRecord = update.rawInput as Record<string, unknown>;
    const command = readStringField(inputRecord, ['CommandLine', 'command_line', 'commandLine']);
    const cwd = readStringField(inputRecord, ['Cwd', 'WorkingDirectory', 'working_dir', 'workingDir', 'cwd']);
    if (command !== undefined) {
      normalizedInput = { command, ...(cwd === undefined ? {} : { cwd }) };
    }
  }

  let normalizedOutput: Record<string, unknown> | undefined;
  if (update.rawOutput && typeof update.rawOutput === 'object' && !Array.isArray(update.rawOutput)) {
    const outputRecord = update.rawOutput as Record<string, unknown>;
    const stdout = readStringField(outputRecord, ['combinedOutput', 'combined_output']);
    const rawExit = outputRecord.exitCode ?? outputRecord.exit_code;
    const exitCode = typeof rawExit === 'number' && Number.isSafeInteger(rawExit) ? rawExit : undefined;
    if (stdout !== undefined || exitCode !== undefined) {
      normalizedOutput = {
        ...(stdout === undefined ? {} : { stdout }),
        ...(exitCode === undefined ? {} : { exitCode }),
      };
    }
  }

  if (!normalizedInput && !normalizedOutput) return update;
  return {
    ...update,
    ...(normalizedInput ? { rawInput: normalizedInput } : {}),
    ...(normalizedOutput ? { rawOutput: normalizedOutput } : {}),
  };
}

function agySelectsApiKeyProvider(homeDir: string): boolean {
  const settingsPath = join(homeDir, '.gemini', 'antigravity-cli', 'settings.json');
  if (!existsSync(settingsPath)) return false;
  try {
    const parsed: unknown = JSON.parse(readFileSync(settingsPath, 'utf8'));
    return Boolean(
      parsed
      && typeof parsed === 'object'
      && !Array.isArray(parsed)
      && 'modelProvider' in parsed
      && parsed.modelProvider,
    );
  } catch {
    return true;
  }
}

function resolveAntigravityChildEnvironment(
  sourceEnv?: Readonly<Record<string, string | undefined>>,
): AcpResolvedChildEnv {
  const home = sourceEnv?.HOME ?? homedir();
  if (!agySelectsApiKeyProvider(home)) {
    return { scrubEnvKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] };
  }
  const extraEnv: Record<string, string> = {};
  const geminiKey = readUserShellEnvVar('GEMINI_API_KEY', sourceEnv);
  const googleKey = readUserShellEnvVar('GOOGLE_API_KEY', sourceEnv);
  if (geminiKey) extraEnv.GEMINI_API_KEY = geminiKey;
  if (googleKey) extraEnv.GOOGLE_API_KEY = googleKey;
  return { extraEnv };
}

export const ANTIGRAVITY_ACP_DIALECT: AcpDialect = {
  resumePreference: 'resume',
  withheldCommands: ['logout'],
  resolveChildEnvironment: resolveAntigravityChildEnvironment,
  questionFromPermission: questionFromAntigravityPermission,
  permissionSummary: extractAntigravityWarning,
  normalizeToolUpdate: normalizeAntigravityToolUpdate,
};
