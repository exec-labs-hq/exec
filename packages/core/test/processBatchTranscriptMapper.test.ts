import assert from 'node:assert/strict';
import test from 'node:test';

import type { AdapterEvent } from '../src/harness-host/adapter.js';
import { ProcessBatchTranscriptMapper } from '../src/harness-host/packs/process_batch/transcriptMapper.js';
import { assertTaskLifecycleContract } from './integration/taskLifecycleContract.js';

test('batch terminal events retain their immutable turn and artifact manifest', async () => {
  const durable: AdapterEvent[] = [];
  const mapper = new ProcessBatchTranscriptMapper(
    () => {},
    {
      emitDurable: async (_sessionId, event) => { durable.push(event); },
      emitCoalesced: () => {},
      tryEmitTransient: () => true,
    },
    {
      open: async (request) => ({
        write: async () => {},
        close: async () => ({
          op: 'content.finalized',
          sessionId: request.sessionId,
          artifactStreamKey: request.artifactStreamKey,
          artifactId: 'artifact-1',
          byteCount: 6,
          complete: true,
        }),
        abort: async () => ({
          op: 'content.finalized',
          sessionId: request.sessionId,
          artifactStreamKey: request.artifactStreamKey,
          byteCount: 6,
          complete: false,
        }),
      }),
    },
    {
      semanticNamespace: 'command_code',
      processTitle: 'Command Code task',
      failureMessage: 'Command Code could not complete that task.',
      timeoutMessage: 'Command Code took too long to complete that task.',
    },
  );
  const session = {
    sessionId: 'conversation-1',
    bindingGeneration: 2,
    nativeSessionId: null,
    worktreePath: '/tmp/worktree',
    modelId: null,
    transcriptProtocol: 'v2' as const,
    activeExecTurnId: 'turn-1' as string | null,
  };

  const turn = await mapper.begin(session, 'turn-1', 'native-turn-1');
  await turn.stdout(Buffer.from('output'));
  session.activeExecTurnId = null;
  await mapper.finish(session, turn, {
    terminalState: 'succeeded',
    exitCode: 0,
    signal: null,
    stdout: 'output',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    durationMs: 5,
  });

  assert.ok(durable.length > 0);
  assertTaskLifecycleContract(durable, {
    execTurnId: 'turn-1',
    terminalStatus: 'completed',
  });
  assert.ok(durable.every((event) => event.execTurnId === 'turn-1'));
  const settledOutput = durable
    .filter((entry) => entry.event.kind === 'item_upsert')
    .filter((entry) => entry.event.kind === 'item_upsert'
      && entry.event.canonicalKey === 'turn/turn-1/stdout')
    .at(-1);
  assert.equal(settledOutput?.event.kind, 'item_upsert');
  if (settledOutput?.event.kind !== 'item_upsert') assert.fail('missing settled output item');
  assert.equal(settledOutput.event.blocks[0]?.storage.kind, 'artifact');
});
