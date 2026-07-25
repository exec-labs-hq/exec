/** git_log — bounded tool contributed by the git-insights skill. */

import type { Session, ToolResult } from '../../../kernel/types.js';
import { nonInteractiveGitEnv, runProcess } from '../../../reliability/processSupervisor.js';
import { oneLine, type ToolSpec } from '../../../tools/Tool.js';

const git_log: ToolSpec = {
  name: 'git_log',
  description: 'List recent commits (oneline) from the project history.',
  risk: 'safe',
  schema: {
    type: 'object',
    properties: { count: { type: 'number', description: 'how many commits (default 10)' } },
  },
  async handler(
    args: { count?: number },
    ctx: Session,
    opts?: { signal?: AbortSignal },
  ): Promise<ToolResult> {
    const count = Math.max(1, Math.min(Math.floor(args.count ?? 10), 100));
    const result = await runProcess({
      program: 'git',
      args: ['log', `-n${count}`, '--oneline'],
      cwd: ctx.cwd,
      env: nonInteractiveGitEnv,
      signal: opts?.signal,
      policy: {
        inactivityTimeoutMs: 15_000,
        hardTimeoutMs: 60_000,
        outputLimitBytes: 512 * 1024,
      },
    });
    const output = `${result.stdout}${result.stderr ? `\n${result.stderr}` : ''}`;
    const summary = result.terminalState === 'cancelled'
      ? 'interrupted by user'
      : result.terminalState === 'timed_out'
        ? 'git log timed out'
        : oneLine(`${result.stdout.split('\n').filter(Boolean).length} commits`);
    return {
      ok: result.terminalState === 'succeeded',
      summary,
      raw: {
        output,
        terminalState: result.terminalState,
        truncated: result.stdoutTruncated || result.stderrTruncated,
      },
    };
  },
};

export default git_log;
