/**
 * bash tool: run a shell command in the session cwd. Marked `irreversible`
 * by default risk — ApprovalPolicyHook applies finer-grained allowlist checks
 * (delete/push/install/…) on top.
 */

import { spawn } from 'node:child_process';
import type { Session, ToolResult } from '../kernel/types.js';
import { oneLine, type ToolSpec } from './Tool.js';

const DEFAULT_TIMEOUT_MS = 120_000;

function run(
  cmd: string,
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ToolResult> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, summary: 'interrupted by user', raw: { aborted: true } });
      return;
    }

    const child = spawn('bash', ['-lc', cmd], { cwd });
    let out = '';
    let err = '';
    let settled = false;
    const finish = (result: ToolResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = () => {
      child.kill('SIGKILL');
      finish({
        ok: false,
        summary: 'interrupted by user',
        raw: { code: null, stdout: out, stderr: err, aborted: true },
      });
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({
        ok: false,
        summary: 'timed out',
        raw: { code: null, stdout: out, stderr: err, timedOut: true },
      });
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (err += d.toString()));
    child.on('error', (e) => {
      finish({ ok: false, summary: `spawn failed: ${e.message}` });
    });
    child.on('close', (code) => {
      const body = (out + (err ? `\n${err}` : '')).trim();
      finish({
        ok: code === 0,
        summary: oneLine(body || `exit ${code}`),
        raw: { code, stdout: out, stderr: err },
      });
    });
  });
}

const bash: ToolSpec = {
  name: 'bash',
  description: 'Run a shell command (bash) in the project root and capture output.',
  risk: 'irreversible',
  schema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'the shell command' },
      timeout_ms: { type: 'number', description: `default ${DEFAULT_TIMEOUT_MS}` },
    },
    required: ['command'],
  },
  async handler(
    args: { command: string; timeout_ms?: number },
    ctx: Session,
    opts?: { signal?: AbortSignal },
  ): Promise<ToolResult> {
    return run(args.command, ctx.cwd, args.timeout_ms ?? DEFAULT_TIMEOUT_MS, opts?.signal);
  },
};

export const bashTools: ToolSpec[] = [bash];
