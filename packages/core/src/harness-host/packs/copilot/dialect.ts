/**
 * GitHub Copilot ACP vendor dialect: scrubs COPILOT_ALLOW_ALL and normalizes shell exit output.
 */

import type * as acp from '@agentclientprotocol/sdk';

import { readUserShellEnvVar } from '../../transport/loginShellEnv.js';
import type { AcpDialect } from '../acp/acpDialect.js';
import { fetchCopilotPlanModels } from './modelCatalog.js';

const SHELL_EXIT_TRAILER = /\n?<shellId: [^>\n]+ completed with exit code (-?\d+)>\s*$/u;

function normalizeCopilotToolUpdate(update: acp.ToolCallUpdate): acp.ToolCallUpdate {
  const raw = update.rawOutput;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('content' in raw)) {
    return update;
  }
  const rawContent = raw.content;
  if (typeof rawContent !== 'string') return update;

  let exitCode: number | undefined;
  if ('contents' in raw && Array.isArray(raw.contents)) {
    for (const entry of raw.contents) {
      if (
        entry && typeof entry === 'object'
        && 'type' in entry && entry.type === 'shell_exit'
        && 'exitCode' in entry && typeof entry.exitCode === 'number' && Number.isInteger(entry.exitCode)
      ) {
        exitCode = entry.exitCode;
        break;
      }
    }
  }
  const trailerMatch = SHELL_EXIT_TRAILER.exec(rawContent);
  if (exitCode === undefined && trailerMatch?.[1] !== undefined) {
    const parsed = Number.parseInt(trailerMatch[1], 10);
    if (Number.isInteger(parsed)) exitCode = parsed;
  }

  const stdout = trailerMatch ? rawContent.replace(SHELL_EXIT_TRAILER, '') : rawContent;
  const filteredContent = update.content?.filter(
    (block) => !(
      block.type === 'content'
      && block.content.type === 'text'
      && block.content.text === rawContent
    ),
  );

  return {
    ...update,
    rawOutput: { stdout, ...(exitCode === undefined ? {} : { exitCode }) },
    ...(filteredContent ? { content: filteredContent } : {}),
  };
}

export const COPILOT_ACP_DIALECT: AcpDialect = {
  requiresHttpMcp: true,
  scrubEnvKeys: ['COPILOT_ALLOW_ALL'],
  withheldCommands: ['allow-all', 'permissions', 'autopilot'],
  launchesWithModel: true,
  resolveChildEnvironment: (sourceEnv) => {
    const extraEnv: Record<string, string> = {};
    for (const key of ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST'] as const) {
      const val = readUserShellEnvVar(key, sourceEnv);
      if (val) extraEnv[key] = val;
    }
    return { extraEnv, scrubEnvKeys: ['COPILOT_ALLOW_ALL'] };
  },
  resolveLaunchArgs: ({ baseArgs, modelId, effort }) => [
    ...baseArgs,
    ...(modelId && modelId !== 'auto' ? ['--model', modelId] : []),
    ...(modelId && modelId !== 'auto' && effort ? ['--reasoning-effort', effort] : []),
  ],
  supplementModels: (sourceEnv) => fetchCopilotPlanModels(sourceEnv),
  normalizeToolUpdate: normalizeCopilotToolUpdate,
};
