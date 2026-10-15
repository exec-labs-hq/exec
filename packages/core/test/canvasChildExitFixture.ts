/**
 * DRAFT (Pi core closure lane). Not run by its author; supervisor-owned execution only.
 *
 * Fixtures for the Canvas physical-exit closure regressions. They reuse the existing
 * patterns: an EventEmitter child with PassThrough stdio and `spawnFn` injection
 * (harnessChildProcessChannel.test.ts), and the recorded-handshake ReplayChannel
 * (integration/canvasCodexReplay.ts). No new production constructor or option is used.
 */
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { CreateSessionRequest } from '../src/harness-host/adapter.js';
import { CodexAdapter } from '../src/harness-host/packs/codex/index.js';
import type { SpawnFn } from '../src/harness-host/transport/childProcessChannel.js';
import { ReplayChannel } from './integration/canvasCodexReplay.js';

export const SESSION = 'b94b18a2-4e10-4c23-a2ab-a5e7ed0eea23';
const CAPABILITY = 'OwnedCanvasRequestCapability';
const ENV = { EXEC_MCP_COMMAND: '/tmp/owned-canvas-stub', EXEC_MCP_SOCKET: '/tmp/owned-canvas.sock' };

export type Trigger = NodeJS.Signals | 'stdin-end';

/** A finite fake child. It exits only for the triggers listed in `exitOn`. */
export interface FiniteChild extends EventEmitter {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  pid: number;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  readonly signals: NodeJS.Signals[];
  readonly exitOn: Set<Trigger>;
  kill(signal?: NodeJS.Signals): boolean;
  stop(signal?: NodeJS.Signals): void;
  readonly alive: boolean;
}

export function finiteChild(exitOn: readonly Trigger[] = []): FiniteChild {
  const child = new EventEmitter() as FiniteChild;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.pid = 4242;
  child.exitCode = null;
  child.signalCode = null;
  Object.defineProperties(child, {
    signals: { value: [] as NodeJS.Signals[] },
    exitOn: { value: new Set<Trigger>(exitOn) },
    alive: { get: () => child.exitCode === null && child.signalCode === null },
  });
  child.stop = (signal) => {
    if (!child.alive) return;
    if (signal) child.signalCode = signal; else child.exitCode = 0;
    child.emit('exit', child.exitCode, child.signalCode);
  };
  child.kill = (signal = 'SIGTERM') => {
    child.signals.push(signal);
    if (child.exitOn.has(signal)) child.stop(signal);
    return true;
  };
  child.stdin.on('finish', () => { if (child.exitOn.has('stdin-end')) child.stop(); });
  return child;
}

const captures = ['handshake', 'turn'].map((name) => readFileSync(
  join(import.meta.dirname, 'golden/codex', `${name}.ndjson`), 'utf8').trim().split('\n'));

/** A real CodexAdapter whose actual ChildProcessChannel is backed by one finite child. */
export function codexFixture(exitOn: readonly Trigger[] = []) {
  const replay = new ReplayChannel(captures);
  const child = finiteChild(exitOn);
  replay.onLine((line) => { child.stdout.write(`${line}\n`); });
  child.stdin.on('data', (chunk: Buffer | string) => {
    for (const line of String(chunk).split('\n')) if (line.trim() !== '') replay.write(line);
  });
  let spawns = 0;
  const spawnFn: SpawnFn = () => { spawns += 1; return child as never; };
  const adapter = new CodexAdapter({ emit: () => undefined, spawnFn });
  return { adapter, child, replay, get spawns() { return spawns; } };
}

export function canvasRequest(extra: Partial<CreateSessionRequest> = {}): CreateSessionRequest {
  return { sessionId: SESSION, threadId: 'owned-thread', worktreePath: '/tmp/owned-worktree',
    sessionMode: 'canvas_scoped', mcpToken: CAPABILITY, bindingGeneration: 1, ...extra };
}

export function ordinaryRequest(): CreateSessionRequest {
  return canvasRequest({ sessionMode: undefined, mcpToken: undefined });
}

export async function withCanvasEnvironment(action: () => Promise<void>): Promise<void> {
  const old = Object.fromEntries(Object.keys(ENV).map((key) => [key, process.env[key]]));
  Object.assign(process.env, ENV);
  try { await action(); } finally {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

export async function ticks(count = 4): Promise<void> {
  for (let index = 0; index < count; index += 1) await new Promise((resolve) => setImmediate(resolve));
}
