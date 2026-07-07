import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translateStream } from '../src/core/streamJson.js';

test('stream-json mapping', () => {
  const lines = [
    JSON.stringify({ type: 'system', subtype: 'init' }),
    JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', thinking: 'let me check the tests' },
          { type: 'text', text: 'checking' },
          { type: 'tool_use', id: 't1', name: 'bash', input: { command: 'pytest' } },
        ],
      },
    }),
    JSON.stringify({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '3 passed' }] },
    }),
    JSON.stringify({ type: 'result', is_error: false, result: 'ok' }),
  ];
  const evs = translateStream(lines, 's');
  const pairs = evs.map((e) => `${e.type}:${e.phase}`);
  assert.ok(pairs.includes('turn_start:confirmed'));
  assert.ok(pairs.includes('reasoning:intent'));
  assert.ok(pairs.includes('tool_call:intent'));
  assert.ok(pairs.includes('tool_result:confirmed'));
  assert.ok(pairs.includes('assistant_text:confirmed'));
  assert.equal(evs[evs.length - 1].type, 'turn_end');

  const tr = evs.find((e) => e.type === 'tool_result')!;
  assert.equal(tr.payload.ok, true);
  assert.equal(tr.payload.summary, '3 passed');
});
