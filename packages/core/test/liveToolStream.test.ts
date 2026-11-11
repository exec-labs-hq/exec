/**
 * Streaming lesson steps (feature: exec-live): a step is handed on the moment it is complete,
 * while the delegate model is still writing the rest of the lesson.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ArrayItemStream } from '../src/voice/live/ArrayItemStream.js';

const lesson = {
  title: 'for loops',
  steps: [
    { id: 'a', say: 'A loop repeats {braces} and "quotes" and \\ slashes.', anchor: { type: 'board' }, ops: [{ op: 'text', at: [0.1, 0.1], text: 'for i in 1...3 {' }] },
    { id: 'b', say: 'Next.', anchor: { type: 'board' }, ops: [] },
  ],
  follow_ups: ['What about a while loop?'],
};

test('every step arrives exactly once, whatever the size of the pieces', () => {
  const raw = JSON.stringify(lesson);
  for (const size of [1, 2, 3, 7, 19, raw.length]) {
    const stream = new ArrayItemStream('steps');
    const got: unknown[] = [];
    for (let at = 0; at < raw.length; at += size) got.push(...stream.push(raw.slice(at, at + size)));
    assert.deepEqual(got, lesson.steps, `pieces of ${size}`);
  }
});

test('a step is not handed on until its closing brace has arrived', () => {
  const stream = new ArrayItemStream('steps');
  assert.deepEqual(stream.push('{"title":"t","steps":[{"id":"a","say":"hi","anchor":{"type":"board"},"ops":[]'), []);
  assert.deepEqual(stream.push('}'), [{ id: 'a', say: 'hi', anchor: { type: 'board' }, ops: [] }]);
});

test('only the named array is read, wherever it sits and whatever else looks like it', () => {
  const stream = new ArrayItemStream('steps');
  const raw = JSON.stringify({ follow_ups: [{ not: 'a step' }], note: 'steps', steps: [{ id: 'x' }], other: [{ id: 'y' }] });
  assert.deepEqual(stream.push(raw), [{ id: 'x' }]);
});

test('text that is not an object with that array yields nothing and never throws', () => {
  for (const raw of ['', '[]', '{"steps":"no"}', '{"steps":[1,2,3]}', '{"steps":[{"a":', '}}}{{{']) {
    assert.doesNotThrow(() => new ArrayItemStream('steps').push(raw));
  }
  assert.deepEqual(new ArrayItemStream('steps').push('{"steps":[1,2,3]}'), []);
});

test('random pieces, hostile text and either layout give exactly the steps written', () => {
  let seed = 7;
  const random = (): number => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  const hostile = ['"steps":[{"a":1}]', '} ] [ {', '\\"', 'caf\u00e9', '{"x":[1,{"y":"]}"}]}', '\n'];
  for (let round = 0; round < 300; round += 1) {
    const steps = Array.from({ length: 1 + Math.floor(random() * 5) }, (_, i) => ({
      id: `s${i}`,
      say: `${pick(hostile)} he said "hi" }`,
      ops: Array.from({ length: Math.floor(random() * 3) }, () => ({ op: 'text', text: pick(hostile), nested: [[1], [{ k: ']' }]] })),
    }));
    const object = random() < 0.5 ? { title: 'steps [', steps, follow_ups: ['a'] } : { steps, other: { steps: [{ no: 1 }] } };
    const raw = random() < 0.5 ? JSON.stringify(object) : JSON.stringify(object, null, 2);
    const stream = new ArrayItemStream('steps');
    const got: unknown[] = [];
    for (let at = 0; at < raw.length;) {
      const size = 1 + Math.floor(random() * 9);
      got.push(...stream.push(raw.slice(at, at + size)));
      at += size;
    }
    assert.deepEqual(got, steps, raw);
  }
});
