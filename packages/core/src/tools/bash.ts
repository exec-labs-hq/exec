/**
 * bash tool: run a shell command in the session cwd. Marked `irreversible`
 * by default risk — ApprovalPolicyHook applies finer-grained allowlist checks.
 */

import type { Session, ToolResult } from '../kernel/types.js';
import { runProcess } from '../reliability/processSupervisor.js';
import { oneLine, type ToolSpec } from './Tool.js';

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 10 * 60_000;
const INACTIVITY_TIMEOUT_MS = 30_000;
const OUTPUT_LIMIT_BYTES = 1024 * 1024;

function boundedTimeout(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(value)) return DEFAULT_TIMEOUT_MS;
  return Math.max(1_000, Math.min(Math.floor(value), MAX_TIMEOUT_MS));
}

async function run(
  cmd: string,
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const result = await runProcess({
    program: 'bash',
    args: ['-lc', cmd],
    cwd,
    signal,
    policy: {
      inactivityTimeoutMs: Math.min(INACTIVITY_TIMEOUT_MS, timeoutMs),
      hardTimeoutMs: timeoutMs,
      outputLimitBytes: OUTPUT_LIMIT_BYTES,
    },
  });
  const body = `${result.stdout}${result.stderr ? `\n${result.stderr}` : ''}`.trim();
  const raw = {
    code: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    stdoutTruncated: result.stdoutTruncated,
    stderrTruncated: result.stderrTruncated,
    terminalState: result.terminalState,
    ...(result.terminalState === 'cancelled' ? { aborted: true } : {}),
    ...(result.terminalState === 'timed_out' ? { timedOut: true, timedOutBy: result.timedOutBy } : {}),
  };
  if (result.terminalState === 'cancelled') {
    return { ok: false, summary: 'interrupted by user', raw };
  }
  if (result.terminalState === 'timed_out') {
    return { ok: false, summary: result.timedOutBy === 'inactivity' ? 'stopped after no progress' : 'timed out', raw };
  }
  return {
    ok: result.terminalState === 'succeeded',
    summary: oneLine(body || `exit ${result.exitCode}`),
    raw,
  };
}

const bash: ToolSpec = {
  name: 'bash',
  description: 'Run a shell command (bash) in the project root and capture bounded output.',
  risk: 'irreversible',
  schema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'the shell command' },
      timeout_ms: { type: 'number', description: `hard timeout; default ${DEFAULT_TIMEOUT_MS}` },
    },
    required: ['command'],
  },
  async handler(
    args: { command: string; timeout_ms?: number },
    ctx: Session,
    opts?: { signal?: AbortSignal },
  ): Promise<ToolResult> {
    return run(args.command, ctx.cwd, boundedTimeout(args.timeout_ms), opts?.signal);
  },
};

export const bashTools: ToolSpec[] = [bash];
