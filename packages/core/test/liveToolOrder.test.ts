/**
 * Spoken configuration tools (`switch_destination`, `switch_project`, `choose_agent`) must settle in
 * order before `start_task` hands work to the desktop, and a failed configuration change in the same
 * utterance must prevent `start_task` from running on the wrong target or agent.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopTools } from '../src/voice/live/DesktopTools.js';
import { LiveCall, type BackendTask } from '../src/voice/live/LiveCall.js';
import { runLiveTool, type LiveToolContext } from '../src/voice/live/runLiveTool.js';
import { TurnActivity } from '../src/voice/live/TurnActivity.js';
import { controlFrames, emitToolRun, pcm, setup, tick } from './support/liveHarness.js';

function createHarness() {
  const events: string[] = [];
  const tasks: BackendTask[] = [];
  const desktop = new DesktopTools();
  const activity = new TurnActivity(() => undefined);
  const call = new LiveCall(
    { append: () => undefined },
    {
      async *run(task) {
        events.push(`task:${task.id}:${task.request}`);
        tasks.push(task);
        yield { type: 'done' };
      },
    },
  );
  const pending = new Map<string, (output: unknown) => void>();
  const ctx: LiveToolContext = {
    call,
    activity,
    desktop,
    isCurrent: () => true,
    recent: () => [],
    onToolCall: ({ callId, name }) => {
      events.push(`ask:${name}:${callId}`);
      pending.set(callId, (output) => {
        events.push(`answer:${name}:${callId}`);
        desktop.answer(callId, output);
      });
    },
  };
  return { events, tasks, activity, call, ctx, pending };
}

test('batched switch_destination, choose_agent, and start_task execute sequentially so delegation uses the chosen target and agent', async (t) => {
  const h = createHarness();
  t.after(async () => { h.call.cancelAll(); await h.call.whenIdle(); });
  const signal = new AbortController().signal;

  const switchPromise = runLiveTool(h.ctx, {
    callId: 'c-switch',
    name: 'switch_destination',
    args: { name: 'vox', kind: 'project' },
  }, signal);
  const choosePromise = runLiveTool(h.ctx, {
    callId: 'c-choose',
    name: 'choose_agent',
    args: { agent: 'Claude Code', model: 'opus', effort: 'high' },
  }, signal);
  const taskPromise = runLiveTool(h.ctx, {
    callId: 'c-task',
    name: 'start_task',
    args: { request: 'Explain how voice delegation works' },
  }, signal) as Promise<Record<string, unknown>>;

  await Promise.resolve();
  assert.deepEqual(
    h.events,
    ['ask:switch_destination:c-switch'],
    'choose_agent and start_task must wait until switch_destination settles',
  );
  assert.equal(h.tasks.length, 0);

  h.pending.get('c-switch')!({ ok: true, workGoesTo: 'vox' });
  await switchPromise;
  await Promise.resolve();
  assert.deepEqual(
    h.events,
    ['ask:switch_destination:c-switch', 'answer:switch_destination:c-switch', 'ask:choose_agent:c-choose'],
    'start_task must wait until choose_agent settles on the new destination',
  );
  assert.equal(h.tasks.length, 0);

  h.pending.get('c-choose')!({ ok: true, agent: 'Claude Code', model: 'opus', effort: 'High' });
  await choosePromise;
  const taskOut = await taskPromise;
  await h.call.whenIdle();

  assert.equal(taskOut.ok, true);
  assert.equal(taskOut.status, 'started');
  assert.equal(h.tasks.length, 1);
  assert.deepEqual(h.events, [
    'ask:switch_destination:c-switch',
    'answer:switch_destination:c-switch',
    'ask:choose_agent:c-choose',
    'answer:choose_agent:c-choose',
    'task:c-task:Explain how voice delegation works',
  ]);
});

test('a failed choose_agent or switch_destination in the same utterance prevents start_task from delegating to the old agent, and clears on the next utterance', async (t) => {
  const h = createHarness();
  t.after(async () => { h.call.cancelAll(); await h.call.whenIdle(); });
  const signal = new AbortController().signal;

  h.activity.openTurn(true);
  const choosePromise = runLiveTool(h.ctx, {
    callId: 'c-bad-agent',
    name: 'choose_agent',
    args: { agent: 'UnknownAgent' },
  }, signal);
  const taskPromise = runLiveTool(h.ctx, {
    callId: 'c-blocked-task',
    name: 'start_task',
    args: { request: 'Refactor the auth middleware' },
  }, signal) as Promise<Record<string, unknown>>;

  await Promise.resolve();
  h.pending.get('c-bad-agent')!({ ok: false, error: 'There is no ready agent called "UnknownAgent".' });
  await choosePromise;
  const blocked = await taskPromise;

  assert.equal(blocked.ok, false, 'start_task must not delegate to the previous agent when choose_agent failed');
  assert.match(String(blocked.error ?? ''), /UnknownAgent|not started|did not/i);
  assert.equal(h.tasks.length, 0);

  // Next user utterance clears the failed configuration state and admits work normally:
  h.activity.openTurn(true);
  const nextOut = (await runLiveTool(h.ctx, {
    callId: 'c-next-turn',
    name: 'start_task',
    args: { request: 'Check git status' },
  }, signal)) as Record<string, unknown>;
  await h.call.whenIdle();
  assert.equal(nextOut.ok, true);
  assert.equal(h.tasks.length, 1);
});

test('LiveVoiceInput holds a batched start_task until choose_agent resolves, then delegates and speaks the result', async () => {
  const toolCalls: Array<{ callId: string; name: string }> = [];
  const { input, engine, board, requests } = setup({
    playoutBufferMs: 0,
    onToolCall: ({ callId, name }) => toolCalls.push({ callId, name }),
  });
  input.micOpened(true);
  await tick(30);
  engine.mic(pcm(3000, 100));
  input.micClosed();
  const socket = board.sockets[0]!;

  emitToolRun(socket, [
    { callId: 'choose-1', name: 'choose_agent', args: { agent: 'Claude Code', model: 'opus', effort: 'high' } },
    { callId: 'task-1', name: 'start_task', args: { request: 'Explain how token refresh works' } },
  ], 'gemini_tc_1');

  await tick(20);
  assert.deepEqual(toolCalls, [{ callId: 'choose-1', name: 'choose_agent' }]);
  assert.equal(requests.length, 0, 'start_task must not emit onRequest before choose_agent resolves');

  input.toolResult('choose-1', { ok: true, agent: 'Claude Code', model: 'opus', effort: 'High' });
  await tick(20);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.request, 'Explain how token refresh works');

  // Simulate acknowledgement audio finishing, then coding agent returning its answer:
  socket.emit({ type: 'session.output_audio.delta', delta: pcm(1800, 100).toString('base64') });
  input.update('task-1', 'done', 'Token refresh rotates expiring sessions using the refresh endpoint.');
  await tick(750);

  const commentary = controlFrames(socket).find((frame) => frame.type === 'session.commentary.append');
  assert.ok(commentary, 'coding agent result must be forwarded to the voice session as commentary');
  assert.equal(commentary.result, true);
  assert.match(String(commentary.content), /Token refresh rotates expiring sessions/);
});
