import assert from 'node:assert/strict';
import test from 'node:test';

import type { AdapterEvent, FlowControlledAdapterEventSink } from '../src/harness-host/adapter.js';
import {
  AcpTranscriptMapper,
  createAcpTranscriptState,
  type AcpTranscriptDescriptor,
  type AcpTranscriptSession,
} from '../src/harness-host/packs/acp/transcriptMapper.js';
import { COPILOT_TRANSCRIPT } from '../src/harness-host/packs/copilot/transcript.js';
import { GROK_BUILD_TRANSCRIPT } from '../src/harness-host/packs/grok_build/transcript.js';
import { KIMI_CODE_TRANSCRIPT } from '../src/harness-host/packs/kimi_code/transcript.js';
import type { ItemUpsertEvent } from '../src/harness-host/protocol.js';
import type { ArtifactContentClient } from '../src/harness-host/transcriptV2.js';

const DESCRIPTORS: readonly AcpTranscriptDescriptor[] = [
  KIMI_CODE_TRANSCRIPT,
  GROK_BUILD_TRANSCRIPT,
  COPILOT_TRANSCRIPT,
];

test('one ACP mapper preserves exact messages, tool IO, content, diffs, and locations for all descriptors', async () => {
  for (const descriptor of DESCRIPTORS) {
    const events: AdapterEvent[] = [];
    const flow: FlowControlledAdapterEventSink = {
      emitDurable: async (_sessionId, event) => { events.push(event); },
      emitCoalesced: (_sessionId, event) => { events.push(event); },
      tryEmitTransient: (_sessionId, event) => {
        events.push(event);
        return true;
      },
    };
    const mapper = new AcpTranscriptMapper(descriptor, () => {}, flow);
    const state = createAcpTranscriptState();
    const session: AcpTranscriptSession = {
      sessionId: `${descriptor.harnessId}-conversation`,
      bindingGeneration: 7,
      nativeSessionId: `${descriptor.harnessId}-native`,
      worktreePath: '/tmp/worktree',
      modelId: null,
      transcriptProtocol: 'v2',
      activeExecTurnId: 'exec-turn-1',
    };
    let sequence = 0;
    const next = (prefix: string) => `${prefix}:${++sequence}`;

    await mapper.handleUpdate(session, state, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'message-1',
      content: { type: 'text', text: 'Exact response' },
    }, next);
    await mapper.handleUpdate(session, state, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-1',
      title: 'Edit package.json',
      kind: 'edit',
      status: 'in_progress',
      rawInput: { path: 'package.json', value: 'exact input' },
      content: [{
        type: 'diff',
        path: '/tmp/worktree/package.json',
        oldText: 'old',
        newText: 'new',
      }],
      locations: [{ path: '/tmp/worktree/package.json', line: 3 }],
    }, next);
    await mapper.handleUpdate(session, state, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-1',
      status: 'completed',
      rawOutput: { changed: true, detail: 'exact output' },
    }, next);
    await mapper.completeMessages(session, state);

    const upserts = events
      .map((entry) => entry.event)
      .filter((event): event is ItemUpsertEvent => event.kind === 'item_upsert');
    assert.equal(upserts.length, 3, descriptor.harnessId);
    const tool = upserts.find((event) => event.canonicalKey === 'tool/tool-1' && event.revision === 1);
    assert.ok(tool, descriptor.harnessId);
    assert.equal(tool.normalizedStatus, 'succeeded');
    assert.deepEqual(
      tool.blocks.map((block) => [block.semanticType, block.storage]),
      [
        ['tool.input', { kind: 'inline_json', value: { path: 'package.json', value: 'exact input' } }],
        ['tool.output', { kind: 'inline_json', value: { changed: true, detail: 'exact output' } }],
        ['file.change', {
          kind: 'inline_json',
          value: {
            type: 'diff',
            path: '/tmp/worktree/package.json',
            oldText: 'old',
            newText: 'new',
          },
        }],
        ['tool.locations', {
          kind: 'inline_json',
          value: [{ path: '/tmp/worktree/package.json', line: 3 }],
        }],
      ],
    );
    const message = upserts.find((event) => event.canonicalKey === 'message/message-1');
    assert.deepEqual(message?.blocks[0]?.storage, { kind: 'inline_text', text: 'Exact response' });
    assert.equal(state.tools.size, 0, `${descriptor.harnessId} completed tools must not remain in memory`);
  }
});

test('anonymous ACP message chunks use the durable Exec turn as their stable identity', async () => {
  const events: AdapterEvent[] = [];
  const mapper = new AcpTranscriptMapper(
    KIMI_CODE_TRANSCRIPT,
    () => {},
    {
      emitDurable: async (_sessionId, event) => { events.push(event); },
      emitCoalesced: () => {},
      tryEmitTransient: () => true,
    },
  );
  const state = createAcpTranscriptState();
  const session: AcpTranscriptSession = {
    sessionId: 'conversation-1',
    bindingGeneration: 1,
    nativeSessionId: 'native-1',
    worktreePath: '/tmp/worktree',
    modelId: null,
    transcriptProtocol: 'v2',
    activeExecTurnId: 'exec-turn-stable',
  };

  for (const text of ['one', ' two']) {
    await mapper.handleUpdate(session, state, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text },
    }, (prefix) => prefix);
  }
  await mapper.completeMessages(session, state);

  const message = events.map((entry) => entry.event).find(
    (event): event is ItemUpsertEvent => event.kind === 'item_upsert',
  );
  assert.equal(message?.canonicalKey, 'message/turn-exec-turn-stable');
  assert.deepEqual(message?.blocks[0]?.storage, { kind: 'inline_text', text: 'one two' });
});

test('ACP native identities produce identical durable item identities in fresh mapper processes', async () => {
  const project = async (): Promise<Array<[string, string]>> => {
    const events: AdapterEvent[] = [];
    const mapper = new AcpTranscriptMapper(
      GROK_BUILD_TRANSCRIPT,
      () => {},
      {
        emitDurable: async (_sessionId, event) => { events.push(event); },
        emitCoalesced: () => {},
        tryEmitTransient: () => true,
      },
    );
    const state = createAcpTranscriptState();
    const session: AcpTranscriptSession = {
      sessionId: 'conversation-stable',
      bindingGeneration: 4,
      nativeSessionId: 'native-stable',
      worktreePath: '/tmp/worktree',
      modelId: null,
      transcriptProtocol: 'v2',
      activeExecTurnId: 'exec-turn-stable',
    };
    await mapper.handleUpdate(session, state, {
      sessionUpdate: 'tool_call',
      toolCallId: 'native-tool-stable',
      title: 'Stable tool',
      status: 'completed',
    }, (prefix) => prefix);
    await mapper.handleUpdate(session, state, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'native-message-stable',
      content: { type: 'text', text: 'Stable message' },
    }, (prefix) => prefix);
    await mapper.completeMessages(session, state);
    return events.flatMap((entry) => entry.event.kind === 'item_upsert'
      ? [[entry.event.canonicalKey, entry.eventId]]
      : []);
  };

  assert.deepEqual(await project(), await project());
});

test('ACP large tool output is written exactly through the artifact channel after its owner item', async () => {
  const trace: string[] = [];
  const events: AdapterEvent[] = [];
  const writes: Uint8Array[] = [];
  const opens: Parameters<ArtifactContentClient['open']>[0][] = [];
  const content: ArtifactContentClient = {
    open: async (request) => {
      trace.push('artifact-open');
      opens.push(request);
      return {
        write: async (chunk) => { writes.push(chunk.slice()); },
        close: async () => ({
          op: 'content.finalized',
          sessionId: request.sessionId,
          artifactStreamKey: request.artifactStreamKey,
          artifactId: 'artifact-large-output',
          byteCount: request.maximumBytes,
          complete: true,
        }),
        abort: async () => ({
          op: 'content.finalized',
          sessionId: request.sessionId,
          artifactStreamKey: request.artifactStreamKey,
          byteCount: 0,
          complete: false,
        }),
      };
    },
  };
  const mapper = new AcpTranscriptMapper(
    COPILOT_TRANSCRIPT,
    () => {},
    {
      emitDurable: async (_sessionId, event) => {
        trace.push('item-commit');
        events.push(event);
      },
      emitCoalesced: () => {},
      tryEmitTransient: () => true,
    },
    content,
  );
  const state = createAcpTranscriptState();
  const session: AcpTranscriptSession = {
    sessionId: 'conversation-artifact',
    bindingGeneration: 9,
    nativeSessionId: 'native-artifact',
    worktreePath: '/tmp/worktree',
    modelId: null,
    transcriptProtocol: 'v2',
    activeExecTurnId: 'exec-turn-artifact',
  };
  const exactOutput = 'large-output\n'.repeat(8_000);

  await mapper.handleUpdate(session, state, {
    sessionUpdate: 'tool_call',
    toolCallId: 'tool-large',
    title: 'Large output',
    kind: 'execute',
    status: 'in_progress',
    rawOutput: exactOutput,
  }, (prefix) => prefix);

  assert.deepEqual(trace, ['item-commit', 'artifact-open']);
  assert.equal(opens.length, 1);
  assert.equal(opens[0]?.sessionId, 'conversation-artifact');
  assert.equal(opens[0]?.bindingGeneration, 9);
  assert.equal(opens[0]?.execTurnId, 'exec-turn-artifact');
  assert.equal(opens[0]?.ownerCanonicalKey, 'tool/tool-large');
  assert.equal(opens[0]?.blockKey, 'raw-output.full');
  assert.equal(opens[0]?.maximumBytes, Buffer.byteLength(exactOutput));
  assert.equal(Buffer.concat(writes).toString('utf8'), exactOutput);
  const item = events[0]?.event;
  assert.equal(item?.kind, 'item_upsert');
  if (item?.kind === 'item_upsert') {
    assert.equal(item.blocks.length, 2);
    assert.equal(item.blocks[0]?.semanticType, 'tool.output.preview');
    assert.equal(item.blocks[0]?.storage.kind, 'inline_text');
    if (item.blocks[0]?.storage.kind === 'inline_text') {
      assert.match(item.blocks[0].storage.text, /bytes omitted/);
      assert.ok(Buffer.byteLength(item.blocks[0].storage.text) <= 64 * 1024);
    }
    assert.deepEqual(item.blocks[1], {
      contentModelVersion: 1,
      blockKey: 'raw-output.full',
      ordinal: 10_001,
      revision: 0,
      semanticType: 'tool.output',
      relation: 'tool_output',
      label: 'Output',
      mediaType: 'text/plain',
      complete: false,
      storage: {
        kind: 'artifact',
        artifactStreamKey: opens[0]?.artifactStreamKey,
      },
    }, 'the authoritative item manifest reserves the complete artifact beside its bounded preview');
  }

  await mapper.handleUpdate(session, state, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tool-large',
    status: 'in_progress',
    rawOutput: `${exactOutput}new tail`,
  }, (prefix) => prefix);
  assert.equal(opens.length, 1, 'intermediate snapshot growth must not rewrite the full artifact');

  await mapper.handleUpdate(session, state, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tool-large',
    status: 'completed',
  }, (prefix) => prefix);
  assert.equal(opens.length, 2, 'the final changed snapshot is persisted exactly once');
  const replayedItem = events.at(-1)?.event;
  assert.equal(replayedItem?.kind, 'item_upsert');
  if (replayedItem?.kind === 'item_upsert') {
    assert.equal(replayedItem.revision, 2);
    assert.equal(replayedItem.blocks[0]?.revision, 1, 'block revision changes only with block content');
  }
});
