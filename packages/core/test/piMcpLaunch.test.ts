import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Duplex, PassThrough } from 'node:stream';
import test from 'node:test';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { PiMcpLaunch } from '../src/harness-host/packs/pi/mcp/launch.js';
import { PiAdapter } from '../src/harness-host/packs/pi/adapter.js';
import { HarnessHost } from '../src/harness-host/host.js';
import type { PiMcpClient } from '../src/harness-host/packs/pi/mcp/client.js';
import type { ExecMcpServer } from '../src/harness-host/mcp/execMcpServer.js';

class PipeEnd extends Duplex {
  peer?: PipeEnd;
  _read() {}
  _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void) {
    this.peer?.push(chunk);
    done();
  }
  _destroy(error: Error | null, done: (error?: Error | null) => void) {
    this.peer?.push(null);
    done(error);
  }
}

class PiChild extends EventEmitter {
  readonly pid = 123456;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly parentPipe = new PipeEnd();
  readonly extensionPipe = new PipeEnd();
  readonly stdio = [this.stdin, this.stdout, this.stderr, this.parentPipe];
  exits = 0;

  constructor() {
    super();
    this.parentPipe.peer = this.extensionPipe;
    this.extensionPipe.peer = this.parentPipe;
    this.stdin.on('finish', () => queueMicrotask(() => this.exit()));
    this.extensionPipe.on('error', () => {});
  }

  kill(signal: NodeJS.Signals) {
    this.signalCode = signal;
    this.exit();
    return true;
  }

  private exit() {
    if (this.exits) return;
    this.exits++;
    this.exitCode = 0;
    this.emit('exit', this.exitCode, this.signalCode);
  }
}

function fixture(
  options: {
    token?: string;
    canvasOnly?: true;
    tools?: string[];
    registrationError?: boolean;
    connectError?: boolean;
    closeFailures?: number;
  } = {},
) {
  const child = new PiChild();
  let closeFailures = options.closeFailures ?? 0;
  let closeCalls = 0;
  let connectedServer: ExecMcpServer | undefined;
  let spawnOptions: SpawnOptions | undefined;
  let spawnArgs: readonly string[] = [];
  let tools = options.tools ?? ['artifact_read'];
  const frames: Record<string, any>[] = [];
  const client = {
    revision: 1,
    instructions: '',
    connect: async (server: ExecMcpServer) => {
      connectedServer = server;
      if (options.connectError) throw new Error('Secret provider detail');
    },
    listTools: () => tools.map((name) => ({ name, inputSchema: { type: 'object' } })),
    close: async () => {
      closeCalls++;
      if (closeFailures-- > 0) throw new Error('Child did not stop');
      tools = [];
    },
  };
  let buffer = '';
  child.extensionPipe.on('data', (chunk) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf('\n');
      if (newline < 0) break;
      const response = JSON.parse(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      frames.push(response);
      if (response.id === '1' && response.result) {
        child.extensionPipe.write(
          JSON.stringify({
            id: '2',
            type: 'ready',
            revision: response.result.revision,
            sessionFile: null,
            toolNames: response.result.tools.map((tool: any) => tool.name),
            ...(options.registrationError ? { error: 'Tool name collision' } : {}),
          }) + '\n',
        );
      }
    }
  });
  const server: ExecMcpServer = {
    command: '/exec/bin/exec-mcp',
    socket: '/exec/mcp.sock',
    ...(options.token ? { token: options.token } : {}),
    ...(options.canvasOnly ? { canvasOnly: true } : {}),
  };
  const launch = new PiMcpLaunch({
    request: {
      sessionId: 'session',
      bindingGeneration: 1,
      threadId: 'thread',
      worktreePath: '/project',
    },
    server,
    resumeSessionFile: null,
    clientFactory: () => client as unknown as PiMcpClient,
    spawnFn: (_command, args, config) => {
      spawnArgs = args;
      spawnOptions = config;
      queueMicrotask(() => {
        if ((config.stdio as unknown[])?.length === 4) {
          child.extensionPipe.write('{"id":"1","type":"catalog"}\n');
        }
      });
      return child as unknown as ChildProcess;
    },
  });
  return {
    launch,
    child,
    frames,
    server,
    connectedServer: () => connectedServer,
    closeCalls: () => closeCalls,
    spawnOptions: () => spawnOptions,
    spawnArgs: () => spawnArgs,
  };
}

test('capability reaches the MCP owner without entering Pi environment, argv, or private messages', async () => {
  const token = 'ScopedCapabilityForThisConversation';
  const f = fixture({ token, tools: ['loop_status', 'loop_report'] });
  await f.launch.start();
  await f.launch.waitReady(true);
  assert.equal(f.connectedServer()?.token, token);
  assert.equal(JSON.stringify(f.spawnOptions()?.env).includes(token), false);
  assert.equal(JSON.stringify(f.spawnArgs()).includes(token), false);
  assert.equal(JSON.stringify(f.frames).includes(token), false);
  assert.equal((f.spawnOptions()?.stdio as unknown[]).length, 4);
  assert.ok(f.spawnArgs().includes('--extension'));
  assert.doesNotThrow(() => f.launch.assertDispatchReady());
  await f.launch.close();
  assert.equal(f.child.exits, 1);
});

test('Canvas refuses a missing critical tool or a non-Canvas catalog', async () => {
  for (const tools of [['canvas_list'], ['canvas_list', 'canvas_screenshot', 'artifact_read']]) {
    const f = fixture({ token: 'CanvasCapability', canvasOnly: true, tools });
    await assert.rejects(f.launch.start(), /could not start|unavailable/);
    assert.equal(f.spawnArgs().length, 0);
    await f.launch.close();
    assert.ok(f.closeCalls() >= 1);
  }
});

test('Loop capabilities require status and reporting tools before Pi starts', async () => {
  for (const tools of [[], ['loop_status'], ['artifact_read']]) {
    const f = fixture({ token: 'LoopCapability', tools });
    await assert.rejects(f.launch.start(), /could not start|unavailable/);
    assert.equal(f.spawnArgs().length, 0);
    await f.launch.close();
  }
});

test('known loss of a required private connection prevents prompt dispatch', async () => {
  const f = fixture({ token: 'LoopCapability', tools: ['loop_status', 'loop_report'] });
  await f.launch.start();
  await f.launch.waitReady(true);
  f.child.extensionPipe.destroy();
  await new Promise((resolve) => setImmediate(resolve));
  assert.throws(() => f.launch.assertDispatchReady(), /unavailable|connection|tools/i);
  await f.launch.close();
});

test('cleanup attempts both owned children, shares concurrent work, and retries failed ownership', async () => {
  const f = fixture({ closeFailures: 1 });
  await f.launch.start();
  await f.launch.waitReady(true);
  const first = f.launch.close();
  assert.equal(first, f.launch.close());
  await assert.rejects(first, /could not finish closing/);
  assert.equal(f.child.exits, 1);
  assert.equal(f.closeCalls(), 1);
  await f.launch.close();
  assert.equal(f.closeCalls(), 2);
});

test('optional registration failure keeps ordinary Pi available after MCP exit confirmation', async () => {
  const f = fixture({ registrationError: true });
  const channel = await f.launch.start();
  await f.launch.waitReady(true);
  assert.equal(f.launch.unavailable, true);
  assert.equal(f.closeCalls(), 1);
  assert.equal(f.child.exits, 0);
  assert.doesNotThrow(() => channel.write('{"type":"get_state"}\n'));
  assert.doesNotThrow(() => f.launch.assertDispatchReady());
  await f.launch.close();
});

test('optional connection failure starts ordinary Pi without an extension or extra descriptor', async () => {
  const f = fixture({ connectError: true });
  await f.launch.start();
  await f.launch.waitReady(true);
  assert.equal(f.launch.unavailable, true);
  assert.equal(f.closeCalls(), 1);
  assert.equal(f.spawnArgs().includes('--extension'), false);
  assert.equal((f.spawnOptions()?.stdio as unknown[]).length, 3);
  await f.launch.close();
});

test('HarnessHost optional MCP failure emits no unbound event and correlates notice to an admitted turn', async () => {
  const prior = process.env.EXEC_MCP_COMMAND;
  process.env.EXEC_MCP_COMMAND = '/exec/bin/exec-mcp';
  try {
    for (const protocol of ['v1', 'v2'] as const) {
      for (const mode of ['create', 'resume'] as const) {
        const child = new PiChild();
        child.stdin.on('data', (chunk: Buffer) => {
          for (const line of chunk.toString('utf8').trim().split('\n').filter(Boolean)) {
            const cmd = JSON.parse(line);
            const data = cmd.type === 'get_state'
              ? { sessionFile: '/project/s.jsonl', isStreaming: false, thinkingLevel: 'medium', model: { provider: 'openai', id: 'gpt-5' } }
              : cmd.type === 'get_available_models' ? { models: [] }
              : cmd.type === 'get_commands' ? { commands: [] } : {};
            child.stdout.write(JSON.stringify({ id: cmd.id, type: 'response', command: cmd.type, success: true, data }) + '\n');
            if (cmd.type === 'prompt') {
              child.stdout.write('{"type":"agent_start"}\n{"type":"agent_settled"}\n');
            }
          }
        });
        const frames: any[] = [];
        const logs: string[] = [];
        const hostRef: { current?: HarnessHost } = {};
        const adapter = new PiAdapter({
          emit: (sid, ev) => hostRef.current!.eventSink()(sid, ev),
          emitV2: {
            emitDurable: (sid, ev) => hostRef.current!.flowControlledEventSink().emitDurable(sid, ev),
            emitCoalesced: (sid, ev) => hostRef.current!.flowControlledEventSink().emitCoalesced(sid, ev),
            tryEmitTransient: (sid, ev) => hostRef.current!.flowControlledEventSink().tryEmitTransient(sid, ev),
          },
          spawnFn: () => child as unknown as ChildProcess,
          mcpClientFactory: () => ({
            revision: 0, instructions: '', listTools: () => [], close: async () => {},
            connect: async () => { throw new Error('mcp offline'); },
          }) as unknown as PiMcpClient,
        });
        const host = (hostRef.current = new HarnessHost({
          hostVersion: '1.0.0', adapters: [adapter],
          transport: { send: (f) => { frames.push(f); }, log: (m) => { logs.push(m); } },
        }));
        const sessionId = `opt-${protocol}-${mode}`;
        const sendReq = (id: string, payload: Record<string, unknown>) =>
          host.handleLine(JSON.stringify({ v: 1, t: 'request', id, payload }));
        await sendReq('c1', mode === 'create'
          ? { op: 'session.create', sessionId, threadId: 't1', harnessId: 'pi', worktreePath: '/project', transcriptProtocol: protocol }
          : { op: 'session.resume', sessionId, threadId: 't1', harnessId: 'pi', worktreePath: '/project', nativeSessionId: '/project/s.jsonl', transcriptProtocol: protocol });
        assert.equal(logs.some((l) => l.includes('dropped event')), false, `no dropped pre-bind event in ${protocol}/${mode}`);
        assert.equal(frames.some((f) => f.t === 'event'), false, `no turnless event during ${mode} in ${protocol}`);
        await sendReq('s1', { op: 'session.send', sessionId, execTurnId: 'turn-1', text: 'hello' });
        const unavailable = frames.filter((f) => f.t === 'event' && f.envelope?.event?.kind === 'activity' && f.envelope?.event?.label === 'Exec tools unavailable');
        assert.equal(unavailable.length, 1, `expected one turn-correlated notice in ${protocol}/${mode}`);
        assert.equal(unavailable[0].envelope.execTurnId, 'turn-1');
        await sendReq('s2', { op: 'session.send', sessionId, execTurnId: 'turn-2', text: 'again' });
        assert.equal(frames.filter((f) => f.t === 'event' && f.envelope?.event?.label === 'Exec tools unavailable').length, 1);
        await sendReq('x1', { op: 'session.close', sessionId });
      }
    }
  } finally {
    if (prior === undefined) delete process.env.EXEC_MCP_COMMAND; else process.env.EXEC_MCP_COMMAND = prior;
  }
});
