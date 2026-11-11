import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SPOKEN_CHARS, spokenText } from '../src/voice/live/spoken.js';
import { RemoteBackend } from '../src/voice/live/RemoteBackend.js';
import type { BackendEvent } from '../src/voice/live/LiveCall.js';

test('screen-only formatting is removed and the words are kept', () => {
  const reply = '## Result\n\n- **Passed**: 12 tests\n- See [the docs](https://example.com/docs) and `npm test`.\n';
  assert.equal(spokenText(reply), 'Result Passed: 12 tests See the docs and npm test.');
});

test('code blocks are not read out', () => {
  assert.equal(
    spokenText('I changed it:\n```ts\nconst a = 1;\n```\nAll done.'),
    'I changed it: (code on screen) All done.',
  );
});

test('bare links are spoken as a link, not spelled out', () => {
  assert.equal(spokenText('Open https://example.com/a/very/long?x=1 now'), 'Open a link now');
});

test('numbered lists lose their numbers and nothing else', () => {
  assert.equal(spokenText('1. first\n2) second'), 'first second');
});

test('a long reply is cut at a sentence and says the rest is on screen', () => {
  const sentence = 'The build finished and every check passed. ';
  const out = spokenText(sentence.repeat(60));
  assert.ok(out.length <= MAX_SPOKEN_CHARS + 30, `${out.length}`);
  assert.match(out, /every check passed\. The rest is on screen\.$/);
});

test('an unbroken wall of text is still cut', () => {
  const out = spokenText('x'.repeat(5000));
  assert.ok(out.length < 1000);
  assert.match(out, /The rest is on screen\.$/);
});

test('empty and whitespace replies stay empty', () => {
  assert.equal(spokenText(''), '');
  assert.equal(spokenText('  \n\t '), '');
});

async function collect(backend: RemoteBackend, id: string, signal = new AbortController().signal) {
  const events: BackendEvent[] = [];
  for await (const event of backend.run({ id, request: 'r', context: [] }, signal)) events.push(event);
  return events;
}

test('a task ends at done and later reports are refused', async () => {
  const sent: string[] = [];
  const backend = new RemoteBackend((task) => sent.push(task.id));
  const done = collect(backend, 't');
  await Promise.resolve();
  assert.deepEqual(sent, ['t']);
  assert.equal(backend.update('t', { type: 'progress', text: 'a' }), true);
  assert.equal(backend.update('t', { type: 'done', text: 'b' }), true);
  assert.deepEqual(await done, [{ type: 'progress', text: 'a' }, { type: 'done', text: 'b' }]);
  assert.equal(backend.update('t', { type: 'say', text: 'late' }), false);
});

test('reports that arrive before the consumer is waiting are not lost', async () => {
  const backend = new RemoteBackend(() => undefined);
  const done = collect(backend, 't');
  backend.update('t', { type: 'say', text: '1' });
  backend.update('t', { type: 'say', text: '2' });
  backend.update('t', { type: 'failed', message: 'no' });
  assert.deepEqual((await done).map((e) => e.type), ['say', 'say', 'failed']);
});

test('aborting ends the task with nothing more', async () => {
  const controller = new AbortController();
  const backend = new RemoteBackend(() => undefined);
  const done = collect(backend, 't', controller.signal);
  controller.abort();
  assert.deepEqual(await done, []);
  assert.equal(backend.update('t', { type: 'done' }), false);
});

test('an unanswered task fails on its deadline', async () => {
  const backend = new RemoteBackend(() => undefined, 30);
  const events = await collect(backend, 't');
  assert.equal(events[0]?.type, 'failed');
});

test('two tasks are independent', async () => {
  const backend = new RemoteBackend(() => undefined);
  const a = collect(backend, 'a');
  const b = collect(backend, 'b');
  backend.update('b', { type: 'done', text: 'B' });
  backend.update('a', { type: 'done', text: 'A' });
  assert.deepEqual(await a, [{ type: 'done', text: 'A' }]);
  assert.deepEqual(await b, [{ type: 'done', text: 'B' }]);
});
