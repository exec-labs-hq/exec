import assert from 'node:assert/strict';
import test from 'node:test';

import type * as acp from '@agentclientprotocol/sdk';

import {
  ANTIGRAVITY_ACP_COMMAND,
  ANTIGRAVITY_ACP_DIALECT,
  AntigravityCliAdapter,
} from '../src/harness-host/packs/antigravity_cli/index.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';
import { assertExactV2Payload, waitForCompletedTurn } from './acpPackV2Assertions.js';
import { assertUnexpectedBindingExitSettlesTurn } from './support/turnTerminalConformance.js';

interface Recorded {
  readonly sessionId: string | null;
  readonly eventId: string;
  readonly event: HarnessEvent;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup() {
  const events: Recorded[] = [];
  const prompts: acp.PromptRequest[] = [];
  const setConfig: acp.SetSessionConfigOptionRequest[] = [];
  const resumed: acp.ResumeSessionRequest[] = [];
  const cancels: string[] = [];
  const turn = deferred<acp.PromptResponse>();
  let callbacks!: {
    onSessionUpdate(update: acp.SessionNotification): void | Promise<void>;
    onPermissionRequest(request: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse>;
    onClosed(): void;
  };
  const configOptions: acp.SessionConfigOption[] = [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'gemini-2.5-pro',
      options: [
        { value: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
        { value: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
      ],
    },
    {
      id: 'thought_level',
      name: 'Thinking',
      category: 'thought_level',
      type: 'select',
      currentValue: 'medium',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ],
    },
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: 'agent',
      options: [
        { value: 'agent', name: 'Agent' },
        { value: 'plan', name: 'Plan' },
      ],
    },
  ];
  const adapter = new AntigravityCliAdapter({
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
      version: '1.5.6',
      settingsPath: '/home/example/.gemini/antigravity-cli/settings.json',
      settingsPresent: true,
    }),
    connectionFactory: async (_request, nextCallbacks) => {
      callbacks = nextCallbacks;
      return {
        client: {
          initializeResult: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
          },
          newSession: async () => ({ sessionId: 'agy-native-1', configOptions }),
          resumeSession: async (req) => {
            resumed.push(req);
            return { configOptions: [] };
          },
          loadSession: async () => {
            throw new Error('Antigravity must prefer session/resume over session/load');
          },
          setConfigOption: async (req) => {
            setConfig.push(req);
            const option = configOptions.find((entry) => entry.id === req.configId);
            if (option?.type === 'select') option.currentValue = String(req.value);
            return { configOptions };
          },
          prompt: async (req) => {
            prompts.push(req);
            return turn.promise;
          },
          cancel: async (sessionId) => { cancels.push(sessionId); },
          close: () => undefined,
        },
        close: async () => undefined,
      };
    },
  });
  return { adapter, events, prompts, setConfig, resumed, cancels, turn, callbacks: () => callbacks };
}

test('Antigravity Tier A ACP exposes models, efforts, commands and read-only questions while denying mutations', async () => {
  assert.deepEqual(ANTIGRAVITY_ACP_COMMAND, ['acp']);
  const harness = setup();
  const inv = await harness.adapter.detect({});
  assert.equal(inv.tier, 'A');
  assert.equal(inv.capabilities.persistentSessions, true);
  assert.equal(inv.capabilities.approvals, 'native_interactive');
  assert.equal(inv.capabilities.questions, true);
  assert.equal(inv.capabilities.commandDiscovery, 'dynamic');
  assert.equal(inv.capabilities.executableCommands, true);
  assert.equal(inv.capabilities.modelSelection, 'in_session');

  const ready = await harness.adapter.create({
    bindingGeneration: 1,
    sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: '/tmp/exec-worktree',
    modelId: 'gemini-2.5-flash',
    filePolicy: 'read_only',
  });
  harness.adapter.bound(ready.session);

  assert.equal(ready.session.nativeSessionId, 'agy-native-1');
  assert.equal(ready.models.length, 2);
  assert.deepEqual(ready.models[0]?.efforts?.map((e) => e.id), ['low', 'medium', 'high']);
  assert.equal(ready.models[0]?.defaultEffort, 'medium');
  assert.deepEqual(harness.setConfig, [
    { sessionId: 'agy-native-1', configId: 'model', value: 'gemini-2.5-flash' },
    { sessionId: 'agy-native-1', configId: 'mode', value: 'plan' },
  ]);

  await harness.adapter.send(ready.session, 'Design the schema', {
    execTurnId: 'turn-1',
    effort: 'high',
  });
  assert.deepEqual(harness.setConfig[2], {
    sessionId: 'agy-native-1',
    configId: 'thought_level',
    value: 'high',
  });

  const questionPromise = harness.callbacks().onPermissionRequest({
    sessionId: 'agy-native-1',
    toolCall: { toolCallId: 'interaction_db_1', title: 'Which database should we target?' },
    options: [
      { optionId: 'pg', name: 'PostgreSQL', kind: 'allow_once' },
      { optionId: 'sqlite', name: 'SQLite', kind: 'allow_once' },
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  const questionEvent = harness.events.find((e) => e.event.kind === 'question')?.event;
  assert.ok(questionEvent && questionEvent.kind === 'question');
  assert.equal(questionEvent.prompt, 'Which database should we target?');
  assert.deepEqual(questionEvent.choices, ['PostgreSQL', 'SQLite']);

  await harness.adapter.respond(ready.session, 'interaction_db_1', { answer: 'PostgreSQL' });
  assert.deepEqual(await questionPromise, { outcome: { outcome: 'selected', optionId: 'pg' } });

  for (const [toolCallId, kind] of [['tool_rm_1', 'execute'], ['interaction_mutation', 'execute'], ['interaction_move', 'move'], ['interaction_mode', 'switch_mode']] as const) {
    const denied = await harness.callbacks().onPermissionRequest({
      sessionId: 'agy-native-1', toolCall: { toolCallId, title: 'Run shell command', kind },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
    });
    assert.deepEqual(denied, { outcome: { outcome: 'selected', optionId: 'deny' } });
  }
  assert.equal(harness.events.some((event) => event.event.kind === 'approval_request'), false);
  harness.turn.resolve({ stopReason: 'end_turn' });
  await new Promise((resolve) => setImmediate(resolve));
  await harness.adapter.close(ready.session);
});

test('Antigravity mutating sessions present vendor security warnings with native approval choices', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'mutating-conversation', threadId: 'thread-1',
    worktreePath: '/tmp/exec-worktree', filePolicy: 'mutating',
  });
  harness.adapter.bound(ready.session);
  const approvalPromise = harness.callbacks().onPermissionRequest({
    sessionId: 'agy-native-1',
    toolCall: { toolCallId: 'tool_rm_1', title: 'Run shell command', kind: 'execute' },
    options: [
      {
        optionId: 'allow_always',
        name: 'Allow always',
        kind: 'allow_always',
        _meta: { 'agy.security.warning': { message: 'Modifies workspace files' } },
      },
      { optionId: 'deny', name: 'Reject', kind: 'reject_once' },
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  const approvalEvent = harness.events.find((e) => e.event.kind === 'approval_request')?.event;
  assert.ok(approvalEvent && approvalEvent.kind === 'approval_request');
  assert.match(approvalEvent.summary, /Modifies workspace files/);
  await harness.adapter.respond(ready.session, 'tool_rm_1', { decision: 'allow_always', allow: true });
  assert.deepEqual(await approvalPromise, { outcome: { outcome: 'selected', optionId: 'allow_always' } });

  await harness.adapter.close(ready.session);
});

test('Antigravity V2 normalizes command tool fields, resumes via session/resume, and settles unexpected exits', async () => {
  const normalized = ANTIGRAVITY_ACP_DIALECT.normalizeToolUpdate?.({
    toolCallId: 'cmd-1',
    rawInput: { CommandLine: 'npm test', WorkingDirectory: '/tmp/worktree' },
    rawOutput: { combinedOutput: 'all green', exit_code: 0 },
  });
  assert.deepEqual(normalized?.rawInput, { command: 'npm test', cwd: '/tmp/worktree' });
  assert.deepEqual(normalized?.rawOutput, { stdout: 'all green', exitCode: 0 });

  const harness = setup();
  const reopened = await harness.adapter.resume({
    bindingGeneration: 2,
    sessionId: 'conversation-v2',
    threadId: 'thread-1',
    worktreePath: '/tmp/exec-worktree',
    nativeSessionId: 'agy-saved-9',
    transcriptProtocol: 'v2',
  });
  harness.adapter.bound(reopened.session);
  assert.equal(harness.resumed.length, 1);
  assert.equal(harness.resumed[0]?.sessionId, 'agy-saved-9');

  await harness.adapter.send(reopened.session, 'Run V2 check', { execTurnId: 'exec-turn-v2' });
  await harness.callbacks().onSessionUpdate({
    sessionId: 'agy-saved-9',
    update: {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'message-v2',
      content: { type: 'text', text: 'Exact answer' },
    },
  });
  await harness.callbacks().onSessionUpdate({
    sessionId: 'agy-saved-9',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-v2',
      title: 'Read config',
      status: 'in_progress',
      rawInput: { path: 'config.json', exact: true },
    },
  });
  await harness.callbacks().onSessionUpdate({
    sessionId: 'agy-saved-9',
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-v2',
      status: 'completed',
      rawOutput: { value: 'exact Antigravity output' },
    },
  });
  harness.turn.resolve({ stopReason: 'end_turn' });
  await waitForCompletedTurn(harness.events);
  assertExactV2Payload(harness.events, 'exact Antigravity output');

  const crashHarness = setup();
  const crashReady = await crashHarness.adapter.create({
    bindingGeneration: 1,
    sessionId: 'conversation-crash',
    threadId: 'thread-1',
    worktreePath: '/tmp/exec-worktree',
  });
  crashHarness.adapter.bound(crashReady.session);
  crashHarness.callbacks().onClosed();
  await new Promise((resolve) => setImmediate(resolve));
  await assertUnexpectedBindingExitSettlesTurn(crashHarness.events, 'antigravity_cli', 'process_exit');
});
