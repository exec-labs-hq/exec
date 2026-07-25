/**
 * git tools: status, diff, commit. Git runs non-interactively through the
 * shared process supervisor so cancellation owns the complete process tree.
 */

import type { Session, ToolResult } from '../kernel/types.js';
import { nonInteractiveGitEnv, runProcess } from '../reliability/processSupervisor.js';
import { oneLine, type ToolSpec } from './Tool.js';

const GIT_POLICY = {
  inactivityTimeoutMs: 15_000,
  hardTimeoutMs: 60_000,
  outputLimitBytes: 1024 * 1024,
} as const;

interface GitResult {
  code: number;
  out: string;
  aborted?: boolean;
  timedOut?: boolean;
  truncated?: boolean;
}

async function git(args: readonly string[], cwd: string, signal?: AbortSignal): Promise<GitResult> {
  const result = await runProcess({
    program: 'git',
    args,
    cwd,
    env: nonInteractiveGitEnv,
    signal,
    policy: GIT_POLICY,
  });
  const out = `${result.stdout}${result.stderr ? `\n${result.stderr}` : ''}`;
  return {
    code: result.exitCode ?? 1,
    out,
    ...(result.terminalState === 'cancelled' ? { aborted: true } : {}),
    ...(result.terminalState === 'timed_out' ? { timedOut: true } : {}),
    ...(result.stdoutTruncated || result.stderrTruncated ? { truncated: true } : {}),
  };
}

function failureSummary(result: GitResult, fallback: string): string {
  if (result.aborted) return 'interrupted by user';
  if (result.timedOut) return 'git command timed out';
  return oneLine(result.out || fallback);
}

const git_status: ToolSpec = {
  name: 'git_status',
  description: 'Show the working-tree status (porcelain).',
  risk: 'safe',
  schema: { type: 'object', properties: {} },
  async handler(
    _args: unknown,
    ctx: Session,
    opts?: { signal?: AbortSignal },
  ): Promise<ToolResult> {
    const result = await git(['status', '--short', '--branch'], ctx.cwd, opts?.signal);
    return {
      ok: result.code === 0 && !result.aborted && !result.timedOut,
      summary: result.code === 0 ? oneLine(result.out || 'clean') : failureSummary(result, 'git status failed'),
      raw: result,
    };
  },
};

const git_diff: ToolSpec = {
  name: 'git_diff',
  description: 'Show the diff of unstaged (or with `staged:true`, staged) changes.',
  risk: 'safe',
  schema: {
    type: 'object',
    properties: { staged: { type: 'boolean' } },
  },
  async handler(
    args: { staged?: boolean },
    ctx: Session,
    opts?: { signal?: AbortSignal },
  ): Promise<ToolResult> {
    const command = ['diff'];
    if (args.staged) command.push('--staged');
    const result = await git(command, ctx.cwd, opts?.signal);
    return {
      ok: result.code === 0 && !result.aborted && !result.timedOut,
      summary: result.code === 0
        ? oneLine(`${result.out.split('\n').length} diff lines`)
        : failureSummary(result, 'git diff failed'),
      raw: result,
    };
  },
};

const git_commit: ToolSpec = {
  name: 'git_commit',
  description: 'Stage all changes and commit with a message.',
  risk: 'reversible',
  schema: {
    type: 'object',
    properties: { message: { type: 'string' } },
    required: ['message'],
  },
  async handler(
    args: { message: string },
    ctx: Session,
    opts?: { signal?: AbortSignal },
  ): Promise<ToolResult> {
    const add = await git(['add', '-A'], ctx.cwd, opts?.signal);
    if (add.code !== 0 || add.aborted || add.timedOut) {
      return { ok: false, summary: failureSummary(add, 'git add failed'), raw: add };
    }
    const commit = await git(['commit', '-m', args.message], ctx.cwd, opts?.signal);
    return {
      ok: commit.code === 0 && !commit.aborted && !commit.timedOut,
      summary: failureSummary(commit, 'git commit failed'),
      raw: commit,
    };
  },
};

export const gitTools: ToolSpec[] = [git_status, git_diff, git_commit];
