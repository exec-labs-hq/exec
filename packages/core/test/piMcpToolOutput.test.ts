import assert from 'node:assert/strict';
import test from 'node:test';
import { preparePiToolOutput } from '../src/harness-host/packs/pi/mcp/toolOutput.js';

const IMAGE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5X8AAAAASUVORK5CYII=';

test('MCP images use binary content storage without base64 in presentation JSON', () => {
  const result = {
    content: [{ type: 'text', text: 'Screenshot' }, { type: 'image', mimeType: 'image/png', data: IMAGE }],
    details: { execMcp: { isError: false, structuredContent: { tab: 1 } } },
  };
  const prepared = preparePiToolOutput(result, 'browser_snapshot', 1, true);
  assert.equal(prepared.length, 2);
  assert.equal(prepared[1].artifact?.mediaType, 'image/png');
  assert.deepEqual(prepared[1].artifact?.bytes, Buffer.from(IMAGE, 'base64'));
  assert.ok(!JSON.stringify(prepared[0]).includes(IMAGE));
  assert.ok(JSON.stringify(prepared[0]).includes('structuredContent'));
  assert.equal(result.content[1].data, IMAGE, 'model-facing result stays unchanged');
});

test('MCP image summary is usable without a durable turn or content storage', () => {
  const prepared = preparePiToolOutput({
    content: [{ type: 'image', mimeType: 'image/jpeg', data: IMAGE }],
    details: { execMcp: { isError: true } },
  }, 'computer_screenshot', 1, false);
  assert.equal(prepared.length, 1);
  assert.ok(!prepared[0].artifact);
  assert.ok(!JSON.stringify(prepared).includes(IMAGE));
  assert.ok(JSON.stringify(prepared).includes('isError'));
});

test('ordinary Pi tool output retains its existing JSON representation', () => {
  const result = { content: [{ type: 'text', text: 'file contents' }], details: { path: '/tmp/a' } };
  const prepared = preparePiToolOutput(result, 'read', 1, true);
  assert.deepEqual(prepared[0].block?.storage, { kind: 'inline_json', value: result });
});

test('malformed or oversized image data never enters binary storage', () => {
  for (const data of ['not-base64', 'A'.repeat(640 * 1024 + 4)]) {
    const prepared = preparePiToolOutput({
      content: [{ type: 'image', mimeType: 'image/png', data }], details: { execMcp: {} },
    }, 'canvas_screenshot', 1, true);
    assert.equal(prepared.length, 1);
    assert.ok(!JSON.stringify(prepared).includes(data));
  }
});
