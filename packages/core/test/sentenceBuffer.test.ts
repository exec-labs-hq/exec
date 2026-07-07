import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SentenceBuffer } from '../src/core/sentenceBuffer.js';

test('sentence buffer yields complete sentences from token deltas', () => {
  const b = new SentenceBuffer();
  assert.deepEqual(b.push('I checked the'), []);
  assert.deepEqual(b.push(' files. Next'), ['I checked the files.']);
  assert.deepEqual(b.push(' I will run tests.'), ['Next I will run tests.']);
});

test('sentence buffer flushes remaining text', () => {
  const b = new SentenceBuffer();
  assert.deepEqual(b.push('Short tail'), []);
  assert.deepEqual(b.flush(), ['Short tail']);
});

test('sentence buffer avoids common abbreviation boundaries', () => {
  const b = new SentenceBuffer();
  assert.deepEqual(b.push('Ask Dr. Smith for logs. '), ['Ask Dr. Smith for logs.']);
});

test('sentence buffer holds short comma clauses below softChars for prosody', () => {
  const b = new SentenceBuffer();
  assert.deepEqual(b.push('I found the issue,'), []);
  assert.deepEqual(b.flush(), ['I found the issue,']);
});

test('sentence buffer flushes a clause boundary once the chunk reaches softChars', () => {
  const b = new SentenceBuffer(); // default softChars = 80
  assert.deepEqual(b.push('short lead-in,'), []); // 14 chars — held
  const out = b.push(' ' + 'x'.repeat(80) + ', and more to come');
  assert.deepEqual(out, ['short lead-in, ' + 'x'.repeat(80) + ',']);
  assert.deepEqual(b.flush(), ['and more to come']);
});

test('sentence buffer clause threshold is tunable via softChars', () => {
  const b = new SentenceBuffer({ softChars: 12 });
  assert.deepEqual(b.push('I found the issue,'), ['I found the issue,']);
});

test('sentence buffer treats semicolons and colons as clause boundaries', () => {
  const b = new SentenceBuffer({ softChars: 10 });
  assert.deepEqual(b.push('first clause; second part'), ['first clause;']);
  assert.deepEqual(b.flush(), ['second part']);
  const c = new SentenceBuffer({ softChars: 10 });
  assert.deepEqual(c.push('the plan is: do the thing'), ['the plan is:']);
});

test('sentence terminators still flush from 12 chars regardless of softChars', () => {
  const b = new SentenceBuffer();
  assert.deepEqual(b.push('Done, all set. Next'), ['Done, all set.']);
});

test('sentence buffer does not force-break below the 220 hard cap', () => {
  const b = new SentenceBuffer();
  assert.deepEqual(b.push('a'.repeat(219)), []);
});

test('sentence buffer force-breaks boundary-less text at the 220 hard cap', () => {
  const b = new SentenceBuffer();
  const words = Array.from({ length: 80 }, (_, i) => `w${i}`).join(' '); // ~309 chars, no punctuation
  const out = b.push(words);
  assert.equal(out.length, 1);
  assert.ok(out[0].length <= 220);
  assert.ok(out[0].length > 200); // broke near the cap at a space, not earlier
});

test('sentence buffer hard cap prefers a clause boundary, then hard-slices', () => {
  const b = new SentenceBuffer();
  const out = b.push('x'.repeat(30) + ',' + 'y'.repeat(250));
  // comma is below softChars so the scan skips it, but the 220 cap falls back to it
  assert.equal(out[0], 'x'.repeat(30) + ',');
  // the remaining unbroken run has no boundary at all → sliced at the cap
  assert.equal(out[1], 'y'.repeat(220));
});
