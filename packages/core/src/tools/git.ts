/**
 * git tools: status, diff, commit. Shell out to the `git` CLI in the session
 * cwd (no simple-git dep). `git_commit` is reversible (a commit can be reset);
 * pushing is left to the bash tool where the irreversible allowlist applies.
 */

import { spawn } from 'node:child_process';
import type { Session, ToolResult } from '../kernel/types.js';
import { oneLine, type ToolSpec } from './Tool.js';

function git(
  args: string[],
  cwd: string,
  signal?: AbortSignal,
): Promise<{ code: number; out: string; aborted?: boolean }> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ code: 1, out: 'interrupted by user', aborted: true });
      return;
    }

    const child = spawn('git', args, { cwd });
    let out = '';
    let settled = false;
    const finish = (result: { code: number; out: string; aborted?: boolean }) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = () => {
      child.kill('SIGKILL');
      finish({ code: 1, out: 'interrupted by user', aborted: true });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (out += d.toString()));
    child.on('error', (e) => finish({ code: 1, out: e.message }));
    child.on('close', (code) => finish({ code: code ?? 1, out }));
  });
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
    const { code, out, aborted } = await git(
      ['status', '--short', '--branch'],
      ctx.cwd,
      opts?.signal,
    );
    return {
      ok: code === 0,
      summary: oneLine(out || 'clean'),
      raw: aborted ? { aborted: true } : out,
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
    const a = ['diff'];
    if (args.staged) a.push('--staged');
    const { code, out, aborted } = await git(a, ctx.cwd, opts?.signal);
    return {
      ok: code === 0,
      summary: aborted ? 'interrupted by user' : oneLine(`${out.split('\n').length} diff lines`),
      raw: aborted ? { aborted: true } : out,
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
    if (add.aborted) return { ok: false, summary: 'interrupted by user', raw: { aborted: true } };
    const { code, out, aborted } = await git(['commit', '-m', args.message], ctx.cwd, opts?.signal);
    return {
      ok: code === 0,
      summary: aborted ? 'interrupted by user' : oneLine(out),
      raw: aborted ? { aborted: true } : out,
    };
  },
};

export const gitTools: ToolSpec[] = [git_status, git_diff, git_commit];
