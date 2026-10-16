import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Options, Query } from '@anthropic-ai/claude-agent-sdk';
import { ClaudeCodeAdapter } from '../src/harness-host/packs/claude_code/index.js';
import type { AdapterEvent } from '../src/harness-host/adapter.js';

export const capability = 'SyntheticClaudeCanvasCapability';
export type OwnerMode = 'preflight' | 'attachment' | 'ended' | 'no-init' | 'factory' | 'factory-uncertain' | 'uncertain' | 'ready';

export async function ownerFixture(mode: OwnerMode) {
  const directory = await mkdtemp(join(tmpdir(), 'exec-claude-owner-'));
  const script = join(directory, 'owned-child.cjs');
  await writeFile(script, "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\n", { flag: 'wx' });
  const keys = ['EXEC_MCP_COMMAND', 'EXEC_MCP_SOCKET', 'EXEC_MCP_TOKEN'];
  const before = keys.map(key => [key, process.env[key]] as const);
  process.env.EXEC_MCP_COMMAND = '/tmp/owned-exec-mcp';
  process.env.EXEC_MCP_SOCKET = '/tmp/owned-exec-mcp.sock';
  process.env.EXEC_MCP_TOKEN = 'SyntheticAmbientCapability';
  const children: Array<{ child: ChildProcess; stop: ChildProcess['kill']; exited: Promise<void> }> = [];
  const events: AdapterEvent[] = [];
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  let options: Options | undefined;
  let closeCalls = 0;
  let phaseEntered!: () => void;
  const entered = new Promise<void>(resolve => { phaseEntered = resolve; });
  let finish!: () => void;
  let done = new Promise<void>(resolve => { finish = resolve; });
  let rejectControl!: (error: Error) => void;
  const blocked = new Promise<never>((_resolve, reject) => { rejectControl = reject; });
  let controlPending = false;
  let attached = false;
  let rejectInterrupt = false;
  let rejectEffort = false;
  let streamError: Error | undefined;
  let queries = 0;
  const block = () => { controlPending = true; phaseEntered(); return blocked; };
  const createQuery = (nativeSessionId: string | undefined) => {
    const ownDone = done;
    const ownFinish = finish;
    return {
      initializationResult: async () => mode === 'no-init' ? block() : ({ models: [], commands: [] }),
      mcpServerStatus: async () => mode === 'preflight' ? block()
        : attached ? [{ name: 'exec-canvas-00000000-0000-4000-8000-000000000011', status: 'connected' }] : [],
      setMcpServers: async () => {
        if (mode === 'attachment') return block();
        attached = true;
        return { added: ['exec-canvas-00000000-0000-4000-8000-000000000011'], removed: [], errors: {} };
      },
      async *[Symbol.asyncIterator]() {
        if (mode === 'no-init') throw new Error(capability);
        yield { type: 'system', subtype: 'init', session_id: nativeSessionId, model: 'fixture' };
        if (mode !== 'ended') await ownDone;
        if (streamError) throw streamError;
      },
      interrupt: async () => { if (rejectInterrupt) throw new Error(capability); },
      applyFlagSettings: async () => { if (rejectEffort) throw new Error(capability); },
      close: () => {
        closeCalls += 1;
        ownFinish();
        if (controlPending) rejectControl(new Error(capability));
        // Match the installed SDK schedule; the fixture never claims vendor proof.
        for (const { child } of children) {
          timers.push(setTimeout(() => child.kill('SIGTERM'), 2_000));
          timers.push(setTimeout(() => child.kill('SIGKILL'), 7_000));
        }
      },
    };
  };
  const adapter = new ClaudeCodeAdapter({
    emit: (_sessionId, event) => { events.push(event); }, executablePath: process.execPath,
    spawnFn: (_command, _args, spawnOptions) => {
      const child = spawn(process.execPath, [script], spawnOptions);
      const stop = child.kill.bind(child);
      let refused = false;
      if (mode === 'uncertain' || mode === 'factory-uncertain') child.kill = signal => {
        if (signal === 'SIGKILL' && !refused) { refused = true; return false; }
        return stop(signal);
      };
      const exited = new Promise<void>((resolve, reject) => {
        child.once('exit', () => resolve()); child.once('error', reject);
      });
      children.push({ child, stop, exited });
      return child;
    },
    queryFactory: input => {
      if (queries++ > 0) {
        done = new Promise<void>(resolve => { finish = resolve; });
        attached = false;
      }
      options = input.options;
      if (mode === 'factory' || mode === 'factory-uncertain' || mode === 'uncertain') {
        options!.spawnClaudeCodeProcess!({ command: process.execPath, args: [], cwd: directory,
          env: {}, signal: new AbortController().signal });
      }
      if (mode === 'factory' || mode === 'factory-uncertain') throw new Error(capability);
      return createQuery(input.options?.sessionId) as unknown as Query;
    },
  });
  return {
    adapter, entered, children, events, closeCalls: () => closeCalls, options: () => options,
    request: { sessionId: '00000000-0000-4000-8000-000000000011', bindingGeneration: 1,
      threadId: 'owned-thread', worktreePath: directory, sessionMode: 'canvas_scoped' as const, mcpToken: capability },
    failInterrupt: () => { rejectInterrupt = true; },
    failEffort: () => { rejectEffort = true; },
    failStream: () => { streamError = new Error(capability); finish(); },
    async cleanup() {
      for (const timer of timers) clearTimeout(timer);
      for (const { child, stop } of children) {
        if (child.exitCode === null && child.signalCode === null) stop('SIGKILL');
      }
      await Promise.all(children.map(entry => entry.exited));
      if (controlPending) rejectControl(new Error('Owned fixture cleanup'));
      finish();
      for (const [key, value] of before) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      await rm(directory, { recursive: true, force: true });
    },
  };
}
