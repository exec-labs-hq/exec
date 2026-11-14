import assert from 'node:assert/strict';
import test from 'node:test';

import * as acp from '@agentclientprotocol/sdk';

import { CopilotAdapter } from '../src/harness-host/packs/copilot/index.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';
import type { HarnessRuntimeEventDraft } from '../src/harness-host/runtimeEvent.js';
import { assertExactV2Payload, waitForCompletedTurn } from './acpPackV2Assertions.js';
import { assertUnexpectedBindingExitSettlesTurn } from './support/turnTerminalConformance.js';

interface Recorded {
  readonly sessionId: string | null;
  readonly eventId: string;
  readonly runtime?: HarnessRuntimeEventDraft;
  readonly event: HarnessEvent;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function setup() {
  const events: Recorded[] = [];
  const prompts: acp.PromptRequest[] = [];
  const cancels: string[] = [];
  const turn = deferred<acp.PromptResponse>();
  let callbacks!: {
    onSessionUpdate(update: acp.SessionNotification): void | Promise<void>;
    onPermissionRequest(request: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse>;
    onClosed(): void;
  };
  const adapter = new CopilotAdapter({
    emit: (sessionId, payload) => events.push({ sessionId, ...payload }),
    emitV2: {
      emitDurable: async (sessionId, payload) => { events.push({ sessionId, ...payload }); },
      emitCoalesced: (sessionId, payload) => { events.push({ sessionId, ...payload }); },
      tryEmitTransient: (sessionId, payload) => {
        events.push({ sessionId, ...payload });
        return true;
      },
    },
    detectFn: async () => ({
      installed: true,
      version: '1.0.0',
      copilotHome: '/home/example/.copilot',
      settingsPath: '/home/example/.copilot/settings.json',
      settingsPresent: true,
    }),
    connectionFactory: async (_request, nextCallbacks) => {
      callbacks = nextCallbacks;
      return {
        client: {
          newSession: async () => ({ sessionId: 'copilot-native-1', configOptions: [] }),
          resumeSession: async () => ({ configOptions: [] }),
          prompt: async (request) => {
            prompts.push(request);
            return turn.promise;
          },
          cancel: async (sessionId) => { cancels.push(sessionId); },
          close: () => {},
        },
        close: async () => {},
      };
    },
  });
  return { adapter, events, prompts, cancels, turn, callbacks: () => callbacks };
}

test('GitHub Copilot ACP maps dynamic commands, streaming text, and native approvals', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: '/tmp/exec-worktree',
  });
  harness.adapter.bound(ready.session);

  assert.equal(ready.session.nativeSessionId, 'copilot-native-1');
  assert.deepEqual(ready.models, []);
  harness.callbacks().onSessionUpdate({
    sessionId: 'copilot-native-1',
    update: {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'review', description: 'Review the patch', input: { hint: 'focus' } }],
    },
  });
  await harness.adapter.invokeCommand(ready.session, {
    id: 'copilot:review', slash: '/review', title: '/review', executable: true,
  }, 'tests only');
  assert.equal(harness.prompts[0]?.prompt[0]?.type, 'text');
  assert.equal((harness.prompts[0]?.prompt[0] as acp.TextContent).text, '/review tests only');

  harness.callbacks().onSessionUpdate({
    sessionId: 'copilot-native-1',
    update: {
      sessionUpdate: 'agent_message_chunk', messageId: 'message-1', content: { type: 'text', text: 'Done' },
    },
  });
  const permission = harness.callbacks().onPermissionRequest({
    sessionId: 'copilot-native-1',
    toolCall: { toolCallId: 'tool-1', title: 'Write package.json' },
    options: [
      { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'deny', name: 'Do not allow', kind: 'reject_once' },
    ],
  });
  await harness.adapter.respond(ready.session, 'tool-1', { decision: 'allow', allow: true });
  assert.deepEqual(await permission, { outcome: { outcome: 'selected', optionId: 'allow' } });

  harness.turn.resolve({ stopReason: 'end_turn' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    harness.events.map((entry) => entry.event.kind),
    ['commands_changed', 'turn', 'phase_changed', 'message_delta', 'approval_request', 'phase_changed', 'message_completed', 'turn', 'phase_changed'],
  );
  assert.equal((harness.events[6]?.event as { text: string }).text, 'Done');
});
test('GitHub Copilot V2 preserves exact ACP message and tool payloads under stable keys', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    sessionId: 'conversation-v2',
    bindingGeneration: 4,
    threadId: 'thread-1',
    worktreePath: '/tmp/exec-worktree',
    transcriptProtocol: 'v2',
  });
  harness.adapter.bound(ready.session);
  await harness.adapter.send(ready.session, 'Use a tool.', { execTurnId: 'exec-turn-1' });
  await harness.callbacks().onSessionUpdate({
    sessionId: 'copilot-native-1',
    update: {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'message-v2',
      content: { type: 'text', text: 'Exact answer' },
    },
  });
  await harness.callbacks().onSessionUpdate({
    sessionId: 'copilot-native-1',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-v2',
      title: 'Read config',
      status: 'in_progress',
      rawInput: { path: 'config.json', exact: true },
    },
  });
  await harness.callbacks().onSessionUpdate({
    sessionId: 'copilot-native-1',
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-v2',
      status: 'completed',
      rawOutput: { value: 'exact Copilot output' },
    },
  });
  harness.turn.resolve({ stopReason: 'end_turn' });
  await waitForCompletedTurn(harness.events);

  assertExactV2Payload(harness.events, 'exact Copilot output');
});

test('GitHub Copilot releases legacy terminal tool labels after emitting their activity', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
  });
  harness.adapter.bound(ready.session);

  await harness.callbacks().onSessionUpdate({
    sessionId: 'copilot-native-1',
    update: {
      sessionUpdate: 'tool_call', toolCallId: 'completed-tool', title: 'Read config', status: 'completed',
    },
  });
  await harness.callbacks().onSessionUpdate({
    sessionId: 'copilot-native-1',
    update: {
      sessionUpdate: 'tool_call', toolCallId: 'failed-tool', title: 'Write config', status: 'in_progress',
    },
  });
  await harness.callbacks().onSessionUpdate({
    sessionId: 'copilot-native-1',
    update: { sessionUpdate: 'tool_call_update', toolCallId: 'failed-tool', status: 'failed' },
  });

  const activities = harness.events
    .map((entry) => entry.event)
    .filter((event): event is Extract<HarnessEvent, { kind: 'activity' }> => event.kind === 'activity');
  assert.deepEqual(activities.map(({ itemId, label, status }) => ({ itemId, label, status })), [
    { itemId: 'completed-tool', label: 'Read config', status: 'succeeded' },
    { itemId: 'failed-tool', label: 'Write config', status: 'started' },
    { itemId: 'failed-tool', label: 'Write config', status: 'failed' },
  ]);
  const labels = (ready.session as unknown as { toolLabels: Map<string, string> }).toolLabels;
  assert.equal(labels.size, 0);
});

test('GitHub Copilot rejects a second active turn and forwards cancellation to ACP', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
  });
  harness.adapter.bound(ready.session);
  await harness.adapter.send(ready.session, 'first task');
  await assert.rejects(harness.adapter.send(ready.session, 'second task'), /still working/);
  await harness.adapter.interrupt(ready.session);
  assert.deepEqual(harness.cancels, ['copilot-native-1']);
});

test('GitHub Copilot holds startup notifications until Harness Host binds the session', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
  });
  harness.callbacks().onSessionUpdate({
    sessionId: 'copilot-native-1',
    update: {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'status', description: 'Show status' }],
    },
  });
  assert.equal(harness.events.length, 0);
  harness.adapter.bound(ready.session);
  assert.equal(harness.events[0]?.event.kind, 'commands_changed');
});

test('GitHub Copilot marks an unexpected ACP close as a terminal binding exit', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree', bindingGeneration: 1,
  });
  harness.adapter.bound?.(ready.session);

  harness.callbacks().onClosed();
  await new Promise((resolve) => setImmediate(resolve));

  await assertUnexpectedBindingExitSettlesTurn(harness.events, 'copilot', 'process_exit');
});

test('GitHub Copilot keeps a routine unmapped ACP notification out of the transcript', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
  });
  harness.adapter.bound(ready.session);

  await harness.callbacks().onSessionUpdate({
    sessionId: 'copilot-native-1',
    update: {
      sessionUpdate: 'session_compacted',
      content: 'private vendor payload',
      authorization: 'Bearer must-not-reach-the-transcript',
    },
  } as unknown as acp.SessionNotification);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(harness.events.length, 0, 'a routine unmapped notification must not surface a transcript fault');
  assert.doesNotMatch(JSON.stringify(harness.events), /private vendor|must-not-reach/);
});

test('GitHub Copilot never binds a conversation when ACP stops during startup', async () => {
  let callbacks!: {
    onSessionUpdate(update: acp.SessionNotification): void | Promise<void>;
    onPermissionRequest(request: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse>;
    onClosed(): void;
  };
  const adapter = new CopilotAdapter({
    emit: () => {},
    connectionFactory: async (_request, nextCallbacks) => {
      callbacks = nextCallbacks;
      return {
        client: {
          newSession: async () => {
            callbacks.onClosed();
            return { sessionId: 'copilot-native-1', configOptions: [] };
          },
          resumeSession: async () => ({ configOptions: [] }),
          prompt: async () => ({ stopReason: 'end_turn' }),
          cancel: async () => {},
          close: () => {},
        },
        close: async () => {},
      };
    },
  });

  await assert.rejects(
    adapter.create({
      bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
    }),
    /stopped while the conversation was starting/,
  );
});

test('GitHub Copilot advertises in-session model selection and exposes only safe settings targets', async () => {
  const harness = setup();
  const item = await harness.adapter.detect({});
  assert.equal(item.readiness, 'ready');
  assert.equal(item.capabilities.modelSelection, 'in_session');
  assert.deepEqual(item.configuration.map((target) => target.id), ['executable_path', 'sign_in', 'settings_file']);
  await assert.rejects(
    harness.adapter.create({
      bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree', modelId: 'unsupported',
    }),
    /chooses its native model/,
  );
});

test('GitHub Copilot steers browser tool on first prompt only when the exec MCP server is attached', async () => {
  const previousCommand = process.env.EXEC_MCP_COMMAND;
  const previousSocket = process.env.EXEC_MCP_SOCKET;
  try {
    process.env.EXEC_MCP_COMMAND = '/Applications/Exec.app/Contents/MacOS/exec-mcp';
    process.env.EXEC_MCP_SOCKET = '/tmp/exec-test/mcp.sock';
    const harness = setup();
    const ready = await harness.adapter.create({
      bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
    });
    harness.adapter.bound(ready.session);

    await harness.adapter.send(ready.session, 'First prompt');
    assert.equal(harness.prompts.length, 1);
    const firstText = (harness.prompts[0]?.prompt[0] as acp.TextContent).text;
    assert.match(firstText, /Exec built-in browser/);
    assert.match(firstText, /First prompt$/);

    // Resolve first turn
    harness.turn.resolve({ stopReason: 'end_turn' });
    await new Promise((resolve) => setImmediate(resolve));

    // Second prompt
    await harness.adapter.send(ready.session, 'Second prompt');
    assert.equal(harness.prompts.length, 2);
    const secondText = (harness.prompts[1]?.prompt[0] as acp.TextContent).text;
    assert.equal(secondText, 'Second prompt');
    assert.doesNotMatch(secondText, /Exec built-in browser/);

    await harness.adapter.close(ready.session);
  } finally {
    if (previousCommand !== undefined) process.env.EXEC_MCP_COMMAND = previousCommand;
    else delete process.env.EXEC_MCP_COMMAND;
    if (previousSocket !== undefined) process.env.EXEC_MCP_SOCKET = previousSocket;
    else delete process.env.EXEC_MCP_SOCKET;
  }
});

test('GitHub Copilot saves the thinking of a failed turn into that turn, not the next one', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    sessionId: 'conversation-v2', bindingGeneration: 1, threadId: 'thread-1',
    worktreePath: '/tmp/exec-worktree', transcriptProtocol: 'v2',
  });
  harness.adapter.bound(ready.session);
  await harness.adapter.send(ready.session, 'First.', { execTurnId: 'exec-turn-1' });
  await harness.callbacks().onSessionUpdate({
    sessionId: 'copilot-native-1',
    update: { sessionUpdate: 'agent_thought_chunk', messageId: 'message-1', content: { type: 'text', text: 'Weighing options' } },
  });
  harness.turn.reject(new Error('the agent crashed'));
  for (let attempt = 0; attempt < 20; attempt += 1) await new Promise((resolve) => setImmediate(resolve));

  const kinds = harness.events.map((entry) => entry.event);
  const saved = kinds.findIndex((event) => event.kind === 'item_upsert' && event.semanticType === 'assistant.reasoning');
  const failed = kinds.findIndex((event) => event.kind === 'turn' && event.status === 'failed');
  assert.ok(saved >= 0, 'the thought is saved when the turn fails');
  assert.ok(saved < failed, 'and it lands before the turn closes');
});
