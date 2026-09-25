/**
 * Supervised, noninteractive process runner for reduced-fidelity harnesses.
 *
 * Tier B tools do not expose an interactive protocol, so this helper is
 * intentionally smaller than the ACP and JSON-RPC transports. It owns only a
 * single bounded invocation with the same worktree and environment boundaries
 * as every other Harness Host child process.
 */

import { runProcess, type ProcessPolicy, type ProcessResult } from '../../reliability/processSupervisor.js';
import { allowlistedEnvironment } from './childProcessChannel.js';

export interface BatchProcessRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  readonly policy: ProcessPolicy;
  readonly onStdout?: (chunk: Uint8Array) => Promise<void>;
  readonly onStderr?: (chunk: Uint8Array) => Promise<void>;
}

export type BatchProcessRunner = (request: BatchProcessRequest) => Promise<ProcessResult>;

/**
 * Start one non-shell command in the validated worktree.
 *
 * The process supervisor gives cancellation a TERM-to-KILL lifecycle and
 * bounds its output. Passing an allowlisted environment prevents a Tier B CLI
 * from receiving unrelated provider credentials from the desktop process.
 */
export const runBatchProcess: BatchProcessRunner = async (request) => runProcess({
  program: request.command,
  args: request.args,
  cwd: request.cwd,
  env: { ...allowlistedEnvironment(), ...(request.env ?? {}) },
  signal: request.signal,
  policy: request.policy,
  onStdout: request.onStdout,
  onStderr: request.onStderr,
});
