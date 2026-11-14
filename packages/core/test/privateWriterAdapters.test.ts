import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import test from 'node:test';

import type { AcpConnectionCallbacks } from '../src/harness-host/packs/acp/acpSessionSetup.js';
import { CursorAdapter } from '../src/harness-host/packs/cursor/index.js';
import { loadPacks, PACK_REGISTRATIONS } from '../src/harness-host/registry.js';

test('every managed agent a person can choose as lesson writer declares the private mode', () => {
  const { adapters } = loadPacks(() => {}, PACK_REGISTRATIONS, undefined);
  assert.equal(adapters.length, 12);
  assert.deepEqual(adapters.map((adapter) => adapter.harnessId).sort(), [
    'antigravity_cli', 'claude_code', 'codex', 'copilot', 'cursor', 'grok_build',
    'hermes', 'kimi_code', 'muse_code', 'omp', 'opencode', 'pi',
  ]);
  for (const adapter of adapters) {
    assert.equal(adapter.supportsToolFreeOutput, true, adapter.harnessId);
  }
});

test('ACP tool_free_output sessions auto-reject permission prompts and capture keyless chunks without hanging', async () => {
  const events: Array<{ kind: string; text?: string; status?: string }> = [];
  const signal = new EventEmitter();
  let callbacks!: AcpConnectionCallbacks;
  let closed = false;
  const adapter = new CursorAdapter({
    emit: (_sid, ev) => {
      events.push({
        kind: ev.event.kind,
        ...('text' in ev.event && typeof ev.event.text === 'string' ? { text: ev.event.text } : {}),
        ...('status' in ev.event && typeof ev.event.status === 'string' ? { status: ev.event.status } : {}),
      });
      if (ev.event.kind === 'turn' && ev.event.status === 'completed') signal.emit('done');
    },
    detectFn: async () => ({ installed: true, version: '1.0.0', settingsPath: '/tmp/c', settingsPresent: false }),
    connectionFactory: async (_req, cb) => {
      callbacks = cb;
      return {
        client: {
          initializeResult: null,
          newSession: async () => ({ sessionId: 'acp-writer-1', configOptions: [] }),
          resumeSession: async () => ({}),
          prompt: async () => {
            const perm = await callbacks.onPermissionRequest({
              sessionId: 'acp-writer-1',
              toolCall: { toolCallId: 'tc-1', title: 'bash' },
              options: [
                { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
                { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
              ],
            } as never);
            assert.deepEqual(perm, { outcome: { outcome: 'selected', optionId: 'deny' } });
            await callbacks.onSessionUpdate({
              sessionId: 'acp-writer-1',
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: '{"lesson":null}' },
              },
            } as never);
            return { stopReason: 'end_turn' as const };
          },
          cancel: async () => {},
          close: () => {},
        },
        close: async () => { closed = true; },
      };
    },
  });

  const ready = await adapter.create({
    sessionId: 'writer-1',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: '/tmp/writer',
    transcriptProtocol: 'v1',
    sessionMode: 'tool_free_output',
  });
  adapter.bound(ready.session);
  const completed = once(signal, 'done');
  await adapter.send(ready.session, 'Extract lesson', { execTurnId: 't1' });
  await completed;
  await adapter.close(ready.session);

  assert.equal(closed, true);
  assert.equal(events.some((e) => e.kind === 'approval_request'), false);
  assert.equal(events.some((e) => e.kind === 'message_completed' && e.text === '{"lesson":null}'), true);
});
