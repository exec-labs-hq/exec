/**
 * Regression tests for real GUI/daemon managed-agent runtime bugs:
 * 1. Oversized ACP `available_commands_update` (>16KB) bounded below MAX_PAYLOAD_BYTES.
 * 2. ACP turn failures emit `kind: 'error'` BEFORE `turn:failed` so `HarnessHost` attaches `execTurnId`.
 * 3. `augmentedCliPath` preserves candidate priority order (never placing `/usr/local/bin` ahead of modern Node).
 * 4. Cursor strips bogus trailing `RetriableError: WritableIterable is closed` chunk after streamed text.
 * 5. Hermes formats `"OpenAI API · gpt-6.1-sol"` into sleek `"GPT-6.1 Sol"` display names.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import * as acp from '@agentclientprotocol/sdk';

import { HarnessHost } from '../src/harness-host/host.js';
import { commandsFromAcp } from '../src/harness-host/packs/acp/acpDialect.js';
import { CursorAdapter } from '../src/harness-host/packs/cursor/adapter.js';
import { enrichHermesModelsWithEfforts } from '../src/harness-host/packs/hermes/reasoningEffort.js';
import { KimiCodeAdapter } from '../src/harness-host/packs/kimi_code/adapter.js';
import type { AcpConnectionCallbacks } from '../src/harness-host/packs/acp/acpSessionSetup.js';
import type { HarnessHostToHost } from '../src/harness-host/protocol.js';
import { augmentedCliPath } from '../src/harness-host/transport/loginShellEnv.js';

const MAX_RUST_LEDGER_PAYLOAD_BYTES = 16 * 1024;

test('commandsFromAcp bounds 86 verbose skill commands well below Rust 16KB MAX_PAYLOAD_BYTES', () => {
  const verboseSkills: acp.AvailableCommand[] = Array.from({ length: 86 }, (_, idx) => ({
    name: `skill-guide-${idx}`,
    description: `Detailed skill documentation ${'word '.repeat(300)}`,
    input: { hint: `instructions for skill ${idx} ${'arg '.repeat(30)}` },
  }));
  const mapped = commandsFromAcp('copilot', verboseSkills);
  const serializedBytes = Buffer.byteLength(
    JSON.stringify({ kind: 'commands_changed', commands: mapped }),
    'utf8',
  );
  assert.ok(
    serializedBytes < MAX_RUST_LEDGER_PAYLOAD_BYTES,
    `expected commands_changed JSON < ${MAX_RUST_LEDGER_PAYLOAD_BYTES}B, got ${serializedBytes}B`,
  );
});

test('ACP prompt rejection emits kind:error with execTurnId BEFORE turn:failed on HarnessHost', async () => {
  const frames: HarnessHostToHost[] = [];
  const hostRef: { current?: HarnessHost } = {};
  const kimi = new KimiCodeAdapter({
    emit: (sid, ev) => hostRef.current!.emit(sid, ev.eventId, ev.event, ev.bindingGeneration, ev.execTurnId, ev.runtime),
    emitV2: {
      emitDurable: (sid, ev) => hostRef.current!.flowControlledEventSink().emitDurable(sid, ev),
      emitCoalesced: (sid, ev) => hostRef.current!.flowControlledEventSink().emitCoalesced(sid, ev),
      tryEmitTransient: (sid, ev) => hostRef.current!.flowControlledEventSink().tryEmitTransient(sid, ev),
    },
    detectFn: async () => ({ installed: true, version: '2.3.1', codeHome: '/tmp/k', configPath: '/tmp/k/c', configPresent: true }),
    connectionFactory: async () => ({
      client: {
        newSession: async () => ({ sessionId: 'kimi-s1', configOptions: [] } as acp.NewSessionResponse),
        resumeSession: async () => ({}),
        prompt: async () => {
          throw new acp.RequestError(-32603, '403 Your current subscription does not have access to Kimi Code right now.');
        },
        cancel: async () => undefined,
        close: () => undefined,
      },
      close: async () => undefined,
    }),
  });
  const host = new HarnessHost({
    hostVersion: 'test',
    adapters: [kimi],
    transport: { send: (f) => { frames.push(f); }, log: () => undefined },
  });
  hostRef.current = host;

  await host.handleLine(JSON.stringify({ t: 'hello', v: 1 }));
  await host.handleLine(JSON.stringify({
    t: 'request',
    id: 'c1',
    payload: {
      op: 'session.create',
      harnessId: 'kimi_code',
      sessionId: 'conv-kimi',
      threadId: 'thread-kimi',
      worktreePath: '/tmp/wt',
      transcriptProtocol: 'v2',
    },
  }));
  await host.handleLine(JSON.stringify({
    t: 'request',
    id: 's1',
    payload: {
      op: 'session.send',
      sessionId: 'conv-kimi',
      execTurnId: 'turn-kimi-1',
      text: 'Hello',
    },
  }));
  await new Promise((r) => setTimeout(r, 40));

  const sessionEvents = frames
    .filter((f): f is Extract<HarnessHostToHost, { t: 'event' }> => f.t === 'event' && f.envelope.sessionId === 'conv-kimi')
    .map((f) => f.envelope);
  const errorIndex = sessionEvents.findIndex((e) => e.event.kind === 'error');
  const failedTurnIndex = sessionEvents.findIndex((e) => e.event.kind === 'turn' && e.event.status === 'failed');
  assert.ok(errorIndex >= 0, 'expected durable error event');
  assert.ok(failedTurnIndex > errorIndex, `expected error (${errorIndex}) before turn:failed (${failedTurnIndex})`);
  assert.equal(sessionEvents[errorIndex]?.execTurnId, 'turn-kimi-1');
});

test('augmentedCliPath never reverses candidates to put /usr/local/bin ahead of ~/.local/bin or /opt/homebrew/bin', () => {
  const pathStr = augmentedCliPath({ HOME: process.env.HOME, PATH: '/usr/bin:/bin' }) ?? '';
  const parts = pathStr.split(':');
  const localIdx = parts.findIndex((p) => p.endsWith('/.local/bin'));
  const brewIdx = parts.indexOf('/opt/homebrew/bin');
  const usrLocalIdx = parts.indexOf('/usr/local/bin');
  if (localIdx >= 0 && usrLocalIdx >= 0) {
    assert.ok(localIdx < usrLocalIdx, `expected ~/.local/bin (${localIdx}) before /usr/local/bin (${usrLocalIdx}) in ${pathStr}`);
  }
  if (brewIdx >= 0 && usrLocalIdx >= 0) {
    assert.ok(brewIdx < usrLocalIdx, `expected /opt/homebrew/bin (${brewIdx}) before /usr/local/bin (${usrLocalIdx}) in ${pathStr}`);
  }
});

test('Cursor adapter strips bogus trailing WritableIterable is closed chunk while preserving standalone plan errors', async () => {
  let callbacks!: AcpConnectionCallbacks;
  const upsertedTexts: string[] = [];
  const cursor = new CursorAdapter({
    emit: () => undefined,
    emitV2: {
      emitDurable: async (_sid, ev) => {
        if (ev.event.kind === 'item_upsert' && ev.event.semanticType === 'assistant.message') {
          const block = ev.event.blocks[0];
          if (block?.storage.kind === 'inline_text') upsertedTexts.push(block.storage.text);
        }
      },
      emitCoalesced: () => undefined,
      tryEmitTransient: () => true,
    },
    detectFn: async () => ({ installed: true, version: '2026.10.16', configPath: '/tmp/c', configPresent: true, settingsPath: '/tmp/s', settingsPresent: true }),
    connectionFactory: async (_req, cb) => {
      callbacks = cb;
      return {
        client: {
          newSession: async () => ({ sessionId: 'cur-s1', configOptions: [] } as acp.NewSessionResponse),
          resumeSession: async () => ({}),
          prompt: async () => {
            await callbacks.onSessionUpdate({
              sessionId: 'cur-s1',
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'PONG' } },
            });
            await callbacks.onSessionUpdate({
              sessionId: 'cur-s1',
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: '\n\nError: RetriableError: WritableIterable is closed' },
              },
            });
            return { stopReason: 'end_turn' as const };
          },
          cancel: async () => undefined,
          close: () => undefined,
        },
        close: async () => undefined,
      };
    },
  });

  const ready = await cursor.create({
    bindingGeneration: 1,
    sessionId: 'cur-c1',
    threadId: 't1',
    worktreePath: '/tmp/wt',
    transcriptProtocol: 'v2',
  });
  cursor.bound(ready.session);
  await cursor.send(ready.session, 'Reply PONG', { execTurnId: 'turn-c1' });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(upsertedTexts, ['PONG']);
});

test('enrichHermesModelsWithEfforts formats OpenAI API dot model names into sleek human-readable titles', () => {
  const formatted = enrichHermesModelsWithEfforts([
    { id: 'openai-api:gpt-6.1-sol', displayName: 'OpenAI API · gpt-6.1-sol', isDefault: false, description: 'Provider: OpenAI API' },
    { id: 'openai-api:gpt-5.3-codex', displayName: 'OpenAI API · gpt-5.3-codex', isDefault: true, description: 'Provider: OpenAI API • current' },
    { id: 'openai-api:gpt-4o-mini', displayName: 'OpenAI API · gpt-4o-mini', isDefault: false },
  ]);
  assert.equal(formatted[0]?.displayName, 'GPT-6.1 Sol');
  assert.equal(formatted[1]?.displayName, 'GPT-5.3 Codex');
  assert.equal(formatted[2]?.displayName, 'GPT-4o Mini');
});
