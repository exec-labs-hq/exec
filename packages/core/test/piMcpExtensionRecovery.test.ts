import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Duplex, PassThrough } from 'node:stream';
import test from 'node:test';
import type { ChildProcess } from 'node:child_process';
import type { Socket } from 'node:net';
import { PiAdapter } from '../src/harness-host/packs/pi/adapter.js';
import type { PiMcpClient } from '../src/harness-host/packs/pi/mcp/client.js';
import {
  installPiMcpExtension,
  PI_MCP_EXTENSION_PATH,
} from '../src/harness-host/packs/pi/mcp/extension.js';
import { PiMcpExtensionWire } from '../src/harness-host/packs/pi/mcp/extensionWire.js';
import { piMcpExtensionPath } from '../src/harness-host/packs/pi/mcp/launch.js';
import type {
  PiExtensionAPI,
  PiExtensionContext,
} from '../src/harness-host/packs/pi/mcp/extensionTypes.js';

test('ordinary chat continues without owned tools or stale guidance after connection loss', async () => {
  const handlers = new Map<string, (event: any, ctx: PiExtensionContext) => any>();
  const tools = new Map<string, any>();
  let active = ['read'];
  let disconnected = false;
  const ctx = { cwd: '/project', sessionManager: { getSessionFile: () => undefined } };
  const api: PiExtensionAPI = {
    on: (event, handler) => handlers.set(event, handler),
    registerTool: (tool) =>
      tools.set(tool.name, { ...tool, sourceInfo: { path: PI_MCP_EXTENSION_PATH } }),
    getAllTools: () => [...tools.values()],
    getActiveTools: () => active,
    setActiveTools: (names) => {
      active = names;
    },
  };
  installPiMcpExtension(api, {
    generation: 0,
    wire: {
      request: async (request) => {
        if (disconnected) throw new Error('Connection closed');
        if (request.type !== 'catalog') return {};
        return {
          revision: 1,
          worktreePath: '/project',
          scoped: false,
          resumeSessionFile: null,
          tools: [{ name: 'artifact_read', inputSchema: { type: 'object' } }],
          instructions: 'Current guidance',
        };
      },
    },
  });
  await handlers.get('session_start')!({}, ctx);
  assert.deepEqual(active, ['read', 'artifact_read']);
  const event = {
    systemPrompt: 'Original',
    systemPromptOptions: { sections: { exec_tools: 'Stale guidance' } },
  };
  disconnected = true;
  assert.equal(await handlers.get('before_agent_start')!(event, ctx), undefined);
  assert.deepEqual(active, ['read']);
  assert.equal('exec_tools' in event.systemPromptOptions.sections, false);
  await assert.rejects(tools.get('artifact_read').execute('call', {}), /no longer available/);
});

test('scoped before_agent_start failure caught by Pi deactivates builtin tools, notifies Core, and blocks tool_call', async () => {
  const handlers = new Map<string, (event: any, ctx: PiExtensionContext) => any>();
  const tools = new Map<string, any>([
    ['read', { name: 'read', sourceInfo: { path: '<builtin:read>' } }],
    ['bash', { name: 'bash', sourceInfo: { path: '<builtin:bash>' } }],
  ]);
  let active = ['read', 'bash'];
  let aborted = 0;
  let catalog = {
    revision: 1,
    worktreePath: '/project',
    scoped: true,
    resumeSessionFile: null,
    tools: [
      { name: 'canvas_list', inputSchema: { type: 'object' } },
      { name: 'canvas_screenshot', inputSchema: { type: 'object' } },
    ],
    instructions: 'Use Canvas tools.',
  };
  const requests: any[] = [];
  const ctx: PiExtensionContext = {
    cwd: '/project',
    sessionManager: { getSessionFile: () => '/session.jsonl' },
    abort: () => {
      aborted += 1;
    },
  };
  const api: PiExtensionAPI = {
    on: (event, handler) => handlers.set(event, handler),
    registerTool: (tool) =>
      tools.set(tool.name, { ...tool, sourceInfo: { path: PI_MCP_EXTENSION_PATH } }),
    getAllTools: () => [...tools.values()],
    getActiveTools: () => active,
    setActiveTools: (names) => {
      active = names;
    },
  };
  installPiMcpExtension(api, {
    generation: 0,
    wire: {
      request: async (request) => {
        requests.push(request);
        if (request.type === 'catalog') return catalog;
        return {};
      },
    },
  });
  await handlers.get('session_start')!({}, ctx);
  assert.deepEqual(active, ['read', 'bash', 'canvas_list', 'canvas_screenshot']);

  // Simulate a local registration conflict during before_agent_start while the wire stays connected,
  // and model Pi 0.87.1's ExtensionRunner.emitBeforeAgentStart catching the handler error.
  tools.set('canvas_open', { name: 'canvas_open', sourceInfo: { path: '/user-ext.ts' } });
  catalog = {
    ...catalog,
    revision: 2,
    tools: [...catalog.tools, { name: 'canvas_open', inputSchema: { type: 'object' } }],
  };
  let caughtError: unknown;
  try {
    await handlers.get('before_agent_start')!(
      { systemPrompt: 'Base', systemPromptOptions: { sections: { exec_tools: 'Old' } } },
      ctx,
    );
  } catch (error) {
    caughtError = error;
  }
  assert.ok(caughtError instanceof Error);
  assert.deepEqual(active, [], 'scoped failure must deactivate builtin fallback tools');
  assert.equal(requests.at(-1)?.type, 'ready');
  assert.ok(requests.at(-1)?.error, 'scoped failure must notify Core to invalidate readiness');

  // When Pi 0.87.1 continues into agent_start or tool_call after catching before_agent_start:
  await handlers.get('agent_start')?.({}, ctx);
  assert.ok(aborted >= 1, 'agent_start must abort the run after scoped preflight failure');
  const blocked = await handlers.get('tool_call')?.(
    { toolCallId: '1', toolName: 'bash', input: { command: 'ls' } },
    ctx,
  );
  assert.deepEqual(blocked, {
    block: true,
    terminate: true,
    reason: 'Exec tools are unavailable.',
  });
});

test('missing required Pi extension API methods fail closed via ready error', async () => {
  const handlers = new Map<string, (event: any, ctx: PiExtensionContext) => any>();
  const requests: any[] = [];
  const brokenApi = {
    on: (event: string, handler: any) => handlers.set(event, handler),
  } as unknown as PiExtensionAPI;
  installPiMcpExtension(brokenApi, {
    generation: 0,
    wire: {
      request: async (request) => {
        requests.push(request);
        if (request.type === 'catalog') {
          return {
            revision: 1,
            worktreePath: '/project',
            scoped: true,
            resumeSessionFile: null,
            tools: [{ name: 'canvas_list', inputSchema: { type: 'object' } }],
            instructions: '',
          };
        }
        return {};
      },
    },
  });
  await handlers.get('session_start')!(
    {},
    { cwd: '/project', sessionManager: { getSessionFile: () => '/s.jsonl' } },
  );
  assert.equal(requests.at(-1)?.type, 'ready');
  assert.ok(requests.at(-1)?.error);
});

test('synchronous abort during a write sends exactly one cancellation', async () => {
  const controller = new AbortController();
  class SocketStub extends EventEmitter {
    frames: any[] = [];
    destroyed = false;
    write(frame: string) {
      this.frames.push(JSON.parse(frame));
      controller.abort();
      return true;
    }
    destroy() {
      this.destroyed = true;
      this.emit('close');
    }
  }
  const socket = new SocketStub();
  const wire = new PiMcpExtensionWire(socket as unknown as Socket);
  await assert.rejects(
    wire.request({ type: 'call', name: 'artifact_read', arguments: {} }, controller.signal),
    /cancelled/,
  );
  assert.deepEqual(
    socket.frames.map((frame) => frame.type),
    ['call', 'cancel'],
  );
  socket.destroy();
});

test('scoped mid-turn extension failure triggers backstop settlement while unrelated extension errors are ignored', async () => {
  const prior = process.env.EXEC_MCP_COMMAND;
  process.env.EXEC_MCP_COMMAND = '/exec/bin/exec-mcp';
  try {
    const toRelay = new PassThrough();
    const fromRelay = new PassThrough();
    const parentPipe = Duplex.from({ readable: toRelay, writable: fromRelay });
    const extPipe = Duplex.from({ readable: fromRelay, writable: toRelay });
    extPipe.on('error', () => {});
    const child = Object.assign(new EventEmitter(), {
      pid: 777, exitCode: null as number | null, signalCode: null as NodeJS.Signals | null,
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      stdio: [] as any[],
      kill(this: EventEmitter & { signalCode: NodeJS.Signals | null; exitCode: number | null }, sig: NodeJS.Signals) { this.signalCode = sig; this.exitCode = 0; this.emit('exit', 0, sig); return true; },
    });
    child.stdio = [child.stdin, child.stdout, child.stderr, parentPipe];
    child.stdin.on('finish', () => { child.exitCode = 0; child.emit('exit', 0, null); });
    const commands: string[] = [];
    child.stdin.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').trim().split('\n').filter(Boolean)) {
        const cmd = JSON.parse(line);
        commands.push(cmd.type);
        const data = cmd.type === 'get_state'
          ? { sessionFile: '/project/s.jsonl', isStreaming: false, thinkingLevel: 'medium', model: { provider: 'openai', id: 'gpt-5' } }
          : cmd.type === 'get_available_models' ? { models: [] }
          : cmd.type === 'get_commands' ? { commands: [] } : {};
        child.stdout.write(JSON.stringify({ id: cmd.id, type: 'response', command: cmd.type, success: true, data }) + '\n');
      }
    });
    let extBuf = '';
    extPipe.on('data', (chunk: Buffer) => {
      extBuf += chunk.toString('utf8');
      while (extBuf.includes('\n')) {
        const nl = extBuf.indexOf('\n');
        const msg = JSON.parse(extBuf.slice(0, nl));
        extBuf = extBuf.slice(nl + 1);
        if (msg.id === '1') {
          extPipe.write(JSON.stringify({ id: '2', type: 'ready', revision: 1, sessionFile: null, toolNames: ['loop_status', 'loop_report'] }) + '\n');
        }
      }
    });
    const events: any[] = [];
    const adapter = new PiAdapter({
      emit: (_sid, ev) => events.push(ev),
      scopedStopGraceMs: 25,
      spawnFn: () => { queueMicrotask(() => extPipe.write('{"id":"1","type":"catalog"}\n')); return child as unknown as ChildProcess; },
      mcpClientFactory: () => ({
        revision: 1, instructions: '', connect: async () => {}, close: async () => {},
        listTools: () => [{ name: 'loop_status', inputSchema: { type: 'object' } }, { name: 'loop_report', inputSchema: { type: 'object' } }],
      }) as unknown as PiMcpClient,
    });
    const ready = await adapter.create({
      sessionId: 'loop-1', bindingGeneration: 1, threadId: 't1', worktreePath: '/project', mcpToken: 'LoopToken',
    });
    await adapter.send(ready.session, 'work', { execTurnId: 'turn-1' });
    // Unrelated user extension error does not fail the scoped session.
    child.stdout.write(JSON.stringify({ type: 'extension_error', extensionPath: '/user/other.ts', event: 'before_agent_start', error: 'ignored' }) + '\n');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(events.some((e) => e.event.kind === 'turn' && e.event.status === 'failed'), false);

    // Bundled extension error during preflight aborts and triggers bounded backstop settlement when Pi never settles.
    child.stdout.write(JSON.stringify({ type: 'extension_error', extensionPath: piMcpExtensionPath(), event: 'before_agent_start', error: 'failed' }) + '\n');
    const deadline = Date.now() + 1000;
    while (!events.some((e) => e.event.kind === 'turn' && e.event.status !== 'started') && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(commands.includes('abort'));
    const terminals = events.filter((e) => e.event.kind === 'turn' && e.event.status !== 'started');
    assert.equal(terminals.length, 1, 'active task reaches exactly one terminal outcome');
    assert.equal(terminals[0].event.status, 'failed');
    await assert.rejects(adapter.send(ready.session, 'next', { execTurnId: 'turn-2' }), /no longer connected|unavailable/i);
    await adapter.close(ready.session);
  } finally {
    if (prior === undefined) delete process.env.EXEC_MCP_COMMAND; else process.env.EXEC_MCP_COMMAND = prior;
  }
});
