import assert from 'node:assert/strict';
import test from 'node:test';

import type { CanUseTool, Options, Query, SDKMessage } from '@anthropic-ai/claude-agent-sdk';

import { ClaudeCodeAdapter } from '../src/harness-host/packs/claude_code/index.js';
import type { HarnessCommand } from '../src/harness-host/protocol.js';

class FakeQuery {
  private delivered = false;
  private stopped = false;
  private wake: (() => void) | null = null;

  async initializationResult() { return { commands: [], models: [] }; }
  close() { this.stopped = true; this.wake?.(); }
  async interrupt() {}

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKMessage> {
    if (!this.delivered) {
      this.delivered = true;
      yield {
        type: 'system', subtype: 'init', session_id: 'native-writer', model: 'test',
      } as SDKMessage;
    }
    if (!this.stopped) await new Promise<void>((resolve) => { this.wake = resolve; });
  }
}

test('Claude tool-free output mode disables every tool and rejects a malicious tool request', async () => {
  const originalCommand = process.env.EXEC_MCP_COMMAND;
  const originalSocket = process.env.EXEC_MCP_SOCKET;
  process.env.EXEC_MCP_COMMAND = '/private/exec/mcp';
  process.env.EXEC_MCP_SOCKET = '/private/exec/mcp.sock';
  try {
    let options: Options | undefined;
    const query = new FakeQuery();
    const events: unknown[] = [];
    const adapter = new ClaudeCodeAdapter({
      emit: (_sessionId, event) => { events.push(event); },
      executablePath: '/usr/local/bin/claude',
      queryFactory: ({ options: selected }) => {
        options = selected;
        return query as unknown as Query;
      },
    });
    const ready = await adapter.create({
      sessionId: 'writer-1', bindingGeneration: 1, threadId: 'memory-lesson:1',
      worktreePath: '/private/exec/memory/writer-runs/1', sessionMode: 'tool_free_output',
    });

    assert.equal(ready.capabilities.commandDiscovery, 'none');
    assert.equal(ready.capabilities.executableCommands, false);
    assert.equal(ready.capabilities.persistentSessions, false);
    assert.equal(ready.capabilities.pluginsOrExtensions, false);
    assert.equal(ready.session.nativeSessionId, null);
    assert.deepEqual(options?.tools, []);
    assert.deepEqual(options?.mcpServers, {});
    assert.equal(options?.strictMcpConfig, true, 'private writer must ignore all on-disk MCP servers');
    assert.deepEqual(options?.settingSources, []);
    assert.equal(options?.persistSession, false, 'private story must not enter Claude session history');
    assert.equal(options?.systemPrompt, 'You are a tool-free assistant. Return only the requested answer.');
    assert.equal(options?.permissionMode, 'dontAsk');
    assert.equal(options?.env?.EXEC_MCP_SOCKET, undefined);
    const canUseTool = options?.canUseTool as CanUseTool;
    const result = await canUseTool('Bash', { command: 'cat /etc/passwd' }, {
      requestId: 'injected', signal: new AbortController().signal,
    } as Parameters<CanUseTool>[2]);
    assert.equal(result?.behavior, 'deny');
    const unexpectedCommand: HarnessCommand = {
      id: 'unexpected', slash: '/unexpected', title: 'Unexpected', executable: true,
    };
    (ready.session as unknown as { commands: Map<string, HarnessCommand> })
      .commands.set(unexpectedCommand.id, unexpectedCommand);
    await assert.rejects(
      adapter.invokeCommand(ready.session, unexpectedCommand),
      /Private lesson writers cannot run commands/,
    );
    assert.equal(events.length, 0, 'tool denial must not solicit an interactive approval');
    await adapter.close(ready.session);
  } finally {
    if (originalCommand === undefined) delete process.env.EXEC_MCP_COMMAND;
    else process.env.EXEC_MCP_COMMAND = originalCommand;
    if (originalSocket === undefined) delete process.env.EXEC_MCP_SOCKET;
    else process.env.EXEC_MCP_SOCKET = originalSocket;
  }
});
