import assert from 'node:assert/strict';
import test from 'node:test';

import { parseSse } from '../src/harness-host/transport/opencode.js';

test('OpenCode SSE parser preserves multiline data and ignores unrelated fields', async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('event: message\ndata: {"type":"message.part.updated",\ndata: "properties":{}}\n\n'));
      controller.close();
    },
  });
  const messages: string[] = [];
  for await (const data of parseSse(stream)) messages.push(data);
  assert.deepEqual(messages, ['{"type":"message.part.updated",\n"properties":{}}']);
});
