/**
 * git_log — tool contributed by the git-insights skill. Registered into the
 * ToolRegistry only when the skill is activated via load_skill (impl guide §7).
 */

import { spawn } from 'node:child_process';
import type { Session, ToolResult } from '../../../kernel/types.js';
import { oneLine, type ToolSpec } from '../../../tools/Tool.js';

function git(args: string[], cwd: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn('git', args, { cwd });
    let out = '';
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (out += d.toString()));
    child.on('error', (e) => resolve({ code: 1, out: e.message }));
    child.on('close', (code) => resolve({ code: code ?? 1, out }));
  });
}

const git_log: ToolSpec = {
  name: 'git_log',
  description: 'List recent commits (oneline) from the project history.',
  risk: 'safe',
  schema: {
    type: 'object',
    properties: { count: { type: 'number', description: 'how many commits (default 10)' } },
  },
  async handler(args: { count?: number }, ctx: Session): Promise<ToolResult> {
    const n = Math.max(1, Math.min(args.count ?? 10, 100));
    const { code, out } = await git(['log', `-n${n}`, '--oneline'], ctx.cwd);
    return {
      ok: code === 0,
      summary: oneLine(`${out.split('\n').filter(Boolean).length} commits`),
      raw: out,
    };
  },
};

export default git_log;
