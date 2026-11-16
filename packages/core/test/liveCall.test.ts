import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LiveCall,
  MAX_ACTIVE_TASKS,
  type BackendEvent,
  type BackendTask,
  type DelegationBackend,
} from '../src/voice/live/LiveCall.js';
import type { Delegation } from '../src/voice/live/LiveSession.js';
import type { AppendKind } from '../src/voice/live/protocol.js';
import { taskAdmissionOutput } from '../src/voice/live/taskAdmission.js';

type Said = [AppendKind, string | null, string];

function harness(run: (task: BackendTask, signal: AbortSignal) => AsyncIterable<BackendEvent>, max?: number) {
  const said: Said[] = [];
  const tasks: BackendTask[] = [];
  const backend: DelegationBackend = {
    run(task, signal) {
      tasks.push(task);
      return run(task, signal);
    },
  };
  const call = new LiveCall({ append: (kind, id, text) => said.push([kind, id, text]) }, backend, max);
  return { call, said, tasks };
}

const delegation = (id: string, request = 'check my files'): Delegation => ({
  id, offsetMs: 0, request, context: [`user: ${request}`],
});

async function* events(...list: BackendEvent[]): AsyncGenerator<BackendEvent> {
  for (const event of list) yield event;
}

test('the backend gets the words, the context and a stable id', async () => {
  const { call, tasks } = harness(() => events({ type: 'done' }));
  call.handle(delegation('d1'));
  await call.whenIdle();
  assert.deepEqual(tasks, [{ id: 'd1', request: 'check my files', context: ['user: check my files'] }]);
});

test('a status is passed on as a status, so the voice can say it in its own words or drop it', async () => {
  const { call, said } = harness(() => events(
    { type: 'status', text: 'I am reading the CI logs.' },
    { type: 'done', text: 'The auth test timed out.' },
  ));
  call.handle(delegation('d1'));
  await call.whenIdle();
  assert.deepEqual(said, [
    ['status', 'd1', 'I am reading the CI logs.'],
    ['commentary', 'd1', 'The auth test timed out.'],
  ]);
});

test('progress is background context, said text is spoken, and a spoken done ends the task', async () => {
  const { call, said } = harness(() => events(
    { type: 'progress', text: 'Reading the folder.' },
    { type: 'say', text: 'Found twelve files so far.' },
    { type: 'done', text: 'There are twelve files.' },
  ));
  call.handle(delegation('d1'));
  await call.whenIdle();
  assert.deepEqual(said, [
    ['thinking', 'd1', 'Reading the folder.'],
    ['commentary', 'd1', 'Found twelve files so far.'],
    ['commentary', 'd1', 'There are twelve files.'],
  ]);
});

test('a task that ends without saying anything is finished and silent', async () => {
  const { call, said } = harness(() => events({ type: 'progress', text: 'Working.' }));
  call.handle(delegation('d1'));
  await call.whenIdle();
  assert.deepEqual(said, [['thinking', 'd1', 'Working.']]);
  assert.equal(call.activeCount, 0);
});

test('a failure is said once, with its reason, and nothing after it is', async () => {
  const { call, said } = harness(() => events(
    { type: 'failed', message: 'The tests did not pass.' },
    { type: 'say', text: 'This must never be spoken.' },
  ));
  call.handle(delegation('d1'));
  await call.whenIdle();
  assert.deepEqual(said, [['commentary', 'd1', "That didn't work. The tests did not pass."]]);
});

test('a backend that throws is told to the person plainly, without the raw error', async () => {
  const { call, said } = harness(async function* () {
    yield { type: 'progress', text: 'Starting.' } as BackendEvent;
    throw new Error('ECONNRESET at /Users/someone/secret/path');
  });
  call.handle(delegation('d1'));
  await call.whenIdle();
  assert.equal(said.length, 2);
  assert.deepEqual(said[1], ['commentary', 'd1', "I couldn't finish that. Nothing was changed that I know of."]);
  for (const [, , text] of said) assert.doesNotMatch(text, /ECONNRESET|secret/);
});

test('failed followed by a throw is still only one spoken ending', async () => {
  const { call, said } = harness(async function* () {
    yield { type: 'failed', message: 'No.' } as BackendEvent;
    throw new Error('late');
  });
  call.handle(delegation('d1'));
  await call.whenIdle();
  assert.equal(said.filter(([kind]) => kind === 'commentary').length, 1);
});

test('a request with no words asks the person to repeat and starts no work', async () => {
  const { call, said, tasks } = harness(() => events({ type: 'done' }));
  call.handle(delegation('d1', ''));
  await call.whenIdle();
  assert.deepEqual(said, [['commentary', 'd1', "I didn't catch that. Could you say it again?"]]);
  assert.equal(tasks.length, 0);
});

test('tasks run side by side and one slow task does not hold up another', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { call, said } = harness(async function* (task) {
    if (task.id === 'slow') await gate;
    yield { type: 'done', text: `${task.id} finished` } as BackendEvent;
  });
  call.handle(delegation('slow'));
  call.handle(delegation('fast'));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(said, [['commentary', 'fast', 'fast finished']]);
  assert.equal(call.activeCount, 1);
  release();
  await call.whenIdle();
  assert.deepEqual(said.map((s) => s[1]), ['fast', 'slow']);
});

test('past the limit a new request is turned down out loud, and a slot frees when one ends', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { call, said } = harness(async function* () {
    await gate;
    yield { type: 'done' } as BackendEvent;
  }, 2);
  call.handle(delegation('a'));
  call.handle(delegation('b'));
  call.handle(delegation('c'));
  assert.deepEqual(said, [['commentary', 'c', "I'm already working on a few things. Let me finish one of them first."]]);
  release();
  await call.whenIdle();
  call.handle(delegation('d'));
  await call.whenIdle();
  assert.equal(said.length, 1, 'a freed slot accepts work again');
  assert.equal(MAX_ACTIVE_TASKS, 4);
});

test('tool admission reports a busy refusal through its tool result without extra commentary', async () => {
  const { call, said, tasks } = harness(async function* (_task, signal) {
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
    yield { type: 'done' };
  }, 1);
  try {
    assert.equal(call.handleToolRequest(delegation('first', 'Read the first file.'), 1), 'started');
    const admission = call.handleToolRequest(delegation('second', 'Read the second file.'), 2);
    assert.equal(admission, 'busy');
    assert.equal(taskAdmissionOutput(admission).ok, false);
    assert.match(taskAdmissionOutput(admission).error as string, /finish one first/i);
    assert.equal(tasks.length, 1, 'the refused task never starts');
    assert.deepEqual(said, [], 'the tool result already asks the voice to explain the refusal');
  } finally {
    call.cancelAll();
    await call.whenIdle();
  }
});

test('the same delegation twice runs once', async () => {
  const { call, tasks } = harness(() => events({ type: 'done' }));
  call.handle(delegation('d1'));
  call.handle(delegation('d1'));
  await call.whenIdle();
  assert.equal(tasks.length, 1);
});

test('hanging up stops every task and nothing is spoken afterwards', async () => {
  const aborted: string[] = [];
  const { call, said } = harness(async function* (task, signal) {
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
    aborted.push(task.id);
    yield { type: 'say', text: 'too late' } as BackendEvent;
    yield { type: 'done', text: 'too late' } as BackendEvent;
  });
  call.handle(delegation('a'));
  call.handle(delegation('b'));
  call.cancelAll();
  await call.whenIdle();
  assert.deepEqual(aborted.sort(), ['a', 'b']);
  assert.deepEqual(said, []);
  assert.equal(call.activeCount, 0);
});

test('a backend that throws because it was stopped says nothing', async () => {
  const { call, said } = harness(async function* (_task, signal) {
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
    throw new Error('aborted');
    yield { type: 'done' } as BackendEvent;
  });
  call.handle(delegation('a'));
  call.cancelAll();
  await call.whenIdle();
  assert.deepEqual(said, []);
});
