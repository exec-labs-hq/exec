/**
 * Supervised `--version` CLI probe and safe file-presence helpers for ACP packs.
 *
 * Uses `runBatchProcess` (`processSupervisor`) rather than raw `node:child_process`.
 */

import { access } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { runBatchProcess } from '../../transport/batch.js';
import { allowlistedEnvironment } from '../../transport/childProcessChannel.js';
import { augmentedCliPath } from '../../transport/loginShellEnv.js';

const VERSION_TIMEOUT_MS = 15_000;
const VERSION_CACHE_TTL_MS = 60_000;
const VERSION_CACHE_MAX_ENTRIES = 32;

const VERSION_PROBE_POLICY = {
  inactivityTimeoutMs: VERSION_TIMEOUT_MS,
  hardTimeoutMs: VERSION_TIMEOUT_MS,
  cancelGraceMs: 500,
  reapTimeoutMs: 500,
  outputLimitBytes: 16_384,
} as const;

const versionCache = new Map<string, { output: string; expiresAt: number }>();
const inFlightProbes = new Map<string, Promise<string>>();

export async function probeAcpCliVersion(executable: string): Promise<string> {
  const now = Date.now();
  const cached = versionCache.get(executable);
  if (cached && cached.expiresAt > now) {
    return cached.output;
  }
  const existing = inFlightProbes.get(executable);
  if (existing) {
    return existing;
  }
  const run = (async () => {
    const cliPath = augmentedCliPath();
    const result = await runBatchProcess({
      command: executable,
      args: ['--version'],
      cwd: tmpdir(),
      env: { ...allowlistedEnvironment(), ...(cliPath ? { PATH: cliPath } : {}) },
      signal: AbortSignal.timeout(VERSION_TIMEOUT_MS),
      policy: VERSION_PROBE_POLICY,
    });
    if (result.terminalState === 'succeeded') {
      const output = `${result.stdout}${result.stderr}`;
      if (versionCache.size >= VERSION_CACHE_MAX_ENTRIES) {
        const oldest = versionCache.keys().next().value;
        if (oldest !== undefined) versionCache.delete(oldest);
      }
      versionCache.set(executable, { output, expiresAt: Date.now() + VERSION_CACHE_TTL_MS });
      return output;
    }
    const error: Error & { code?: string } = new Error('CLI version probe failed.');
    if (result.exitCode === null && result.signal === null && result.terminalState === 'failed') {
      error.code = 'ENOENT';
    }
    throw error;
  })().finally(() => {
    inFlightProbes.delete(executable);
  });
  inFlightProbes.set(executable, run);
  return run;
}

export function parseCliVersion(output: string): string | undefined {
  return /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(output)?.[1];
}

export async function fileExistsSafe(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
