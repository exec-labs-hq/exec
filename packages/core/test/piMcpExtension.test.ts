import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import type { Socket } from 'node:net';
import {
  installPiMcpExtension,
  PI_MCP_EXTENSION_PATH,
} from '../src/harness-host/packs/pi/mcp/extension.js';
import { PiMcpExtensionWire } from '../src/harness-host/packs/pi/mcp/extensionWire.js';
import { piMcpToolResult } from '../src/harness-host/packs/pi/mcp/extensionResult.js';
import { isPiMcpRequest, parsePiMcpCatalog } from '../src/harness-host/packs/pi/mcp/wire.js';
import type { PiMcpCatalog } from '../src/harness-host/packs/pi/mcp/wire.js';
import type {
  PiExtensionAPI,
  PiExtensionContext,
} from '../src/harness-host/packs/pi/mcp/extensionTypes.js';

const ctx: PiExtensionContext = {
  cwd: '/project',
  sessionManager: { getSessionFile: () => '/session.jsonl' },
};
const schema = {
  type: 'object',
  $defs: { name: { type: 'string' } },
  properties: {
    name: { $ref: '#/$defs/name' },
    value: { anyOf: [{ type: 'number' }, { type: 'null' }] },
  },
  additionalProperties: false,
};

function fixture() {
  const handlers = new Map<string, (event: any, context: PiExtensionContext) => any>();
  const tools = new Map<string, any>();
  tools.set('read', { name: 'read', sourceInfo: { path: '<builtin:read>' } });
  let active = ['read'];
  let catalog: PiMcpCatalog = {
    revision: 1,
    worktreePath: '/project',
    scoped: false,
    resumeSessionFile: null,
    tools: [{ name: 'artifact_read', description: 'Read an artifact', inputSchema: schema }],
    instructions: 'Use artifact tools for artifacts.',
  };
  const requests: any[] = [];
  const api: PiExtensionAPI = {
    on: (name, handler) => handlers.set(name, handler),
    getAllTools: () => [...tools.values()],
    getActiveTools: () => active,
    setActiveTools: (names) => {
      active = names.filter((name) => tools.has(name));
    },
    registerTool: (tool) =>
      tools.set(tool.name, { ...tool, sourceInfo: { path: PI_MCP_EXTENSION_PATH } }),
  };
  const runtime = {
    generation: 0,
    wire: {
      request: async (request: any) => {
        requests.push(request);
        if (request.type === 'catalog') return catalog;
        if (request.type === 'call')
          return { content: [{ type: 'text', text: 'failed' }], isError: true };
        return {};
      },
    },
  };
  installPiMcpExtension(api, runtime);
  return {
    tools,
    requests,
    api,
    runtime,
    setCatalog: (next: PiMcpCatalog) => {
      catalog = next;
    },
    catalog: () => catalog,
    event: (name: string, event: any = {}, context = ctx) => handlers.get(name)?.(event, context),
    handler: (name: string) => handlers.get(name),
  };
}

test('registers unchanged JSON Schema and attests effective tools before ready', async () => {
  const f = fixture();
  await f.event('session_start');
  assert.deepEqual(f.tools.get('artifact_read').parameters, schema);
  assert.deepEqual(f.api.getActiveTools(), ['read', 'artifact_read']);
  assert.deepEqual(f.requests.at(-1), {
    type: 'ready',
    revision: 1,
    sessionFile: '/session.jsonl',
    toolNames: ['artifact_read'],
  });
  const event = { prompt: 'exact original text', systemPromptOptions: { sections: {} } };
  await f.event('before_agent_start', event);
  assert.equal(event.prompt, 'exact original text');
  assert.deepEqual(event.systemPromptOptions.sections, { exec_tools: f.catalog().instructions });
});

test('refuses collisions without replacing builtin or user tools', async () => {
  const f = fixture();
  f.tools.set('artifact_read', {
    name: 'artifact_read',
    sourceInfo: { path: '/user-extension.ts' },
  });
  await f.event('session_start');
  assert.equal(f.tools.get('artifact_read').sourceInfo.path, '/user-extension.ts');
  assert.equal(f.requests.at(-1).error, 'Exec tools could not be initialized.');
});

test('withdrawal deactivates only owned tools and stale calls fail closed', async () => {
  const f = fixture();
  await f.event('session_start');
  const execute = f.tools.get('artifact_read').execute;
  f.setCatalog({ ...f.catalog(), revision: 2, tools: [] });
  await f.event('before_agent_start', { systemPromptOptions: { sections: {} } });
  assert.deepEqual(f.api.getActiveTools(), ['read']);
  await assert.rejects(execute('call', {}), /no longer available/);
});

test('reused prompt sections clear guidance after empty instructions or refresh failure', async () => {
  const f = fixture();
  f.setCatalog({ ...f.catalog(), scoped: true });
  await f.event('session_start');
  const event = { systemPromptOptions: { sections: {} as Record<string, string> } };
  await f.event('before_agent_start', event);
  assert.equal(event.systemPromptOptions.sections.exec_tools, f.catalog().instructions);
  f.setCatalog({ ...f.catalog(), instructions: '' });
  await f.event('before_agent_start', event);
  assert.equal(event.systemPromptOptions.sections.exec_tools, undefined);
  f.setCatalog({ ...f.catalog(), instructions: 'Current guidance' });
  await f.event('before_agent_start', event);
  f.setCatalog({ ...f.catalog(), worktreePath: '/another-project' });
  await assert.rejects(f.event('before_agent_start', event), /different project/);
  assert.equal(event.systemPromptOptions.sections.exec_tools, undefined);
});

test('reload retains scoped guards and consumed resume permission before refresh', async () => {
  const f = fixture();
  f.setCatalog({ ...f.catalog(), scoped: true, resumeSessionFile: '/resume.jsonl' });
  await f.event('session_start');
  assert.equal(f.event('session_before_switch', { targetSessionFile: '/resume.jsonl' }), undefined);
  f.tools.delete('artifact_read');
  installPiMcpExtension(f.api, f.runtime);
  assert.deepEqual(f.event('session_before_switch', { targetSessionFile: '/other.jsonl' }), {
    cancel: true,
  });
  assert.deepEqual(f.event('session_before_fork'), { cancel: true });
  await f.event('session_start');
  assert.deepEqual(f.event('session_before_switch', { targetSessionFile: '/resume.jsonl' }), {
    cancel: true,
  });
});

test('old extension execution is disabled when a reload takes ownership', async () => {
  const f = fixture();
  await f.event('session_start');
  const execute = f.tools.get('artifact_read').execute;
  f.tools.delete('artifact_read');
  installPiMcpExtension(f.api, f.runtime);
  await f.event('session_start');
  await assert.rejects(execute('call', {}), /no longer available/);
});

test('preserves scoped identity while allowing the requested resume once', async () => {
  const f = fixture();
  f.setCatalog({ ...f.catalog(), scoped: true, resumeSessionFile: '/resume.jsonl' });
  await f.event('session_start');
  assert.deepEqual(f.event('session_before_switch', { targetSessionFile: '/other.jsonl' }), {
    cancel: true,
  });
  assert.equal(f.event('session_before_switch', { targetSessionFile: '/resume.jsonl' }), undefined);
  assert.deepEqual(f.event('session_before_switch', { targetSessionFile: '/resume.jsonl' }), {
    cancel: true,
  });
  assert.deepEqual(f.event('session_before_fork'), { cancel: true });
});

test('ordinary session switching remains available and wrong project refuses attachment', async () => {
  const f = fixture();
  await f.event('session_start');
  assert.equal(f.event('session_before_switch'), undefined);
  assert.equal(f.event('session_before_fork'), undefined);
  await f.event('session_start', {}, { ...ctx, cwd: '/another-project' });
  assert.ok(f.requests.at(-1).error);
  assert.deepEqual(f.api.getActiveTools(), ['read']);
});

test('scoped session guards survive a later catalog failure', async () => {
  const f = fixture();
  f.setCatalog({ ...f.catalog(), scoped: true });
  await f.event('session_start');
  f.setCatalog({ ...f.catalog(), worktreePath: '/other-project' });
  await assert.rejects(f.event('before_agent_start'), /different project/);
  assert.deepEqual(f.event('session_before_switch'), { cancel: true });
  assert.deepEqual(f.event('session_before_fork'), { cancel: true });
});

test('project identity accepts symlink and canonical spellings of the same directory', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'exec-pi-extension-'));
  try {
    const project = join(directory, 'project');
    const alias = join(directory, 'alias');
    mkdirSync(project);
    symlinkSync(project, alias, 'dir');
    const f = fixture();
    f.setCatalog({ ...f.catalog(), worktreePath: alias });
    await f.event('session_start', {}, { ...ctx, cwd: project });
    assert.equal(f.requests.at(-1).error, undefined);
    assert.deepEqual(f.requests.at(-1).toolNames, ['artifact_read']);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('retains images, structured data, and MCP failure status in Pi results', async () => {
  const image = { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' };
  const result = piMcpToolResult({
    content: [image],
    structuredContent: { retryable: false },
    isError: true,
  });
  assert.deepEqual(result.content, [image, { type: 'text', text: '{"retryable":false}' }]);
  const f = fixture();
  await f.event('session_start');
  assert.deepEqual(f.event('tool_result', { toolName: 'artifact_read', details: result.details }), {
    isError: true,
  });
  assert.equal(f.event('tool_result', { toolName: 'read', details: result.details }), undefined);
  assert.throws(
    () => piMcpToolResult({ content: [{ type: 'resource', resource: {} }] }),
    /unsupported/,
  );
});

class FakeSocket extends EventEmitter {
  destroyed = false;
  frames: any[] = [];
  write(frame: string, callback?: (error?: Error) => void) {
    this.frames.push(JSON.parse(frame));
    callback?.();
    return true;
  }
  destroy() {
    this.destroyed = true;
    this.emit('close');
    return this;
  }
}

test('wire cancels one request, preserves others, and rejects malformed responses', async () => {
  const socket = new FakeSocket();
  const wire = new PiMcpExtensionWire(socket as unknown as Socket);
  const abort = new AbortController();
  const first = wire.request({ type: 'catalog' }, abort.signal);
  const second = wire.request({ type: 'catalog' });
  abort.abort();
  await assert.rejects(first, /cancelled/);
  assert.deepEqual(socket.frames[2], { id: '3', type: 'cancel', targetId: '1' });
  socket.emit('data', Buffer.from('{"id":"2","result":{"ok":true}}\n'));
  assert.deepEqual(await second, { ok: true });
  const third = wire.request({ type: 'catalog' });
  socket.emit('data', Buffer.from('{not-json}\n'));
  await assert.rejects(third, /invalid response/);
  assert.equal(socket.destroyed, true);
});

test('wire bounds pending work and allocates IDs only for admitted frames', async () => {
  const socket = new FakeSocket();
  const wire = new PiMcpExtensionWire(socket as unknown as Socket);
  await assert.rejects(
    wire.request({ type: 'call', name: 'x', arguments: { x: 'x'.repeat(1024 * 1024) } }),
    /size limit/,
  );
  const pending = Array.from({ length: 8 }, () => wire.request({ type: 'catalog' }));
  const observed = Promise.allSettled(pending);
  assert.equal(socket.frames[0].id, '1');
  await assert.rejects(wire.request({ type: 'catalog' }), /concurrency/);
  socket.destroy();
  assert.ok((await observed).every((item) => item.status === 'rejected'));
});

test('catalog and requests reject malformed boundary data', () => {
  const f = fixture();
  assert.equal(isPiMcpRequest({ id: '1', type: 'call', name: 'a', arguments: {} }), true);
  assert.equal(isPiMcpRequest({ id: '1', type: 'call', name: 'a', arguments: [] }), false);
  assert.throws(
    () =>
      parsePiMcpCatalog({ ...f.catalog(), tools: [f.catalog().tools[0], f.catalog().tools[0]] }),
    /invalid tool/,
  );
});
