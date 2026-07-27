import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { HostedInferenceClient } from '../src/inference/client.js';

async function listen(handler: Parameters<typeof createServer>[0]) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing address');
  return { server, baseURL: `http://127.0.0.1:${address.port}` };
}
const tokens = {
  async require() {
    return { token: 'exec-token' };
  },
};

test('hosted completion maps the neutral request and parses fragmented SSE', async () => {
  let body: any;
  const { server, baseURL } = await listen((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer exec-token');
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      body = JSON.parse(Buffer.concat(chunks).toString());
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: message\ndata: {"kind":"te');
      res.write(
        'xt","text":"hello"}\n\nevent: message\ndata: {"kind":"usage","inputTokens":2,"outputTokens":1}\n\n',
      );
      res.end('event: done\ndata: {"request_id":"r1"}\n\n');
    });
  });
  try {
    const client = new HostedInferenceClient({ baseURL, tokens });
    const events = [];
    for await (const event of client.completion('anthropic', {
      model: 'claude-test',
      system: 'system',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      maxTokens: 99,
      thinking: true,
      thinkingBudget: 12,
      threadId: '00000000-0000-4000-8000-000000000001',
    }))
      events.push(event);
    assert.equal(body.provider, 'anthropic');
    assert.equal(body.max_tokens, 99);
    assert.equal(body.thinking_budget, 12);
    assert.equal(body.thread_id, '00000000-0000-4000-8000-000000000001');
    assert.deepEqual(events, [
      { kind: 'text', text: 'hello' },
      { kind: 'usage', inputTokens: 2, outputTokens: 1 },
    ]);
  } finally {
    server.close();
    await once(server, 'close');
  }
});

test('hosted completion cancellation aborts the Exec API request', async () => {
  let canceled!: () => void;
  const canceledRequest = new Promise<void>((resolve) => (canceled = resolve));
  const { server, baseURL } = await listen((req, res) => {
    req.on('aborted', canceled);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: message\ndata: {"kind":"text","text":"first"}\n\n');
  });
  try {
    const client = new HostedInferenceClient({ baseURL, tokens });
    const abort = new AbortController();
    const stream = client.completion('anthropic', {
      model: 'claude-test',
      system: '',
      messages: [],
      tools: [],
      signal: abort.signal,
    });
    const iterator = stream[Symbol.asyncIterator]();
    assert.deepEqual(await iterator.next(), {
      done: false,
      value: { kind: 'text', text: 'first' },
    });
    abort.abort();
    await assert.rejects(() => iterator.next(), /abort/i);
    await Promise.race([
      canceledRequest,
      new Promise((_, reject) => setTimeout(() => reject(new Error('request not canceled')), 1000)),
    ]);
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  }
});

test('hosted completion first-event deadline aborts a silent stream', async () => {
  const { server, baseURL } = await listen((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.flushHeaders();
  });
  try {
    const client = new HostedInferenceClient({
      baseURL, tokens, connectTimeoutMs: 100, firstEventTimeoutMs: 20, idleTimeoutMs: 20,
    });
    await assert.rejects(async () => {
      for await (const event of client.completion('openai', {
        model: 'test', system: '', messages: [], tools: [],
      })) void event;
    }, /first event timed out/);
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  }
});

test('hosted completion exposes only stable upstream error codes', async () => {
  const { server, baseURL } = await listen((_req, res) => {
    res.writeHead(422, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({ error: { code: 'unsupported_model', message: 'provider secret detail' } }),
    );
  });
  try {
    const client = new HostedInferenceClient({ baseURL, tokens });
    await assert.rejects(async () => {
      for await (const event of client.completion('openai', {
        model: 'bad',
        system: '',
        messages: [],
        tools: [],
        maxTokens: 1,
      }))
        void event;
    }, /unsupported_model/);
  } finally {
    server.close();
    await once(server, 'close');
  }
});

test('hosted STT sends auth, start metadata, PCM, and yields transcripts', async () => {
  const { server, baseURL } = await listen((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ server, path: '/v1/inference/stt' });
  let binary = false;
  wss.on('connection', (socket, request) => {
    assert.equal(request.headers.authorization, 'Bearer exec-token');
    socket.on('message', (raw, isBinary) => {
      if (isBinary) {
        binary = true;
        return;
      }
      const event = JSON.parse(raw.toString());
      if (event.type === 'start') assert.equal(event.model, 'nova-3');
      if (event.type === 'input_end') {
        socket.send(
          JSON.stringify({ type: 'transcript', text: 'hello exec', final: true, confidence: 0.9 }),
        );
        socket.send(JSON.stringify({ type: 'done' }));
      }
    });
  });
  async function* pcm() {
    yield Buffer.from([1, 2, 3, 4]);
  }
  try {
    const client = new HostedInferenceClient({ baseURL, tokens });
    const out = [];
    for await (const transcript of client.stt(pcm(), 'deepgram', 'nova-3', 'en'))
      out.push(transcript);
    assert.equal(binary, true);
    assert.deepEqual(out, [{ text: 'hello exec', isFinal: true, confidence: 0.9 }]);
  } finally {
    wss.close();
    server.close();
    await Promise.all([once(wss, 'close'), once(server, 'close')]);
  }
});

test('hosted TTS first-audio deadline terminates a silent body', async () => {
  const { server, baseURL } = await listen((_req, res) => {
    res.writeHead(200, { 'content-type': 'audio/L16' });
    res.flushHeaders();
  });
  try {
    const client = new HostedInferenceClient({
      baseURL, tokens, connectTimeoutMs: 100, firstEventTimeoutMs: 20,
    });
    await assert.rejects(async () => {
      for await (const chunk of client.tts('hello', {
        provider: 'cartesia', model: 'sonic', voice: 'v', format: 'pcm16k',
      })) void chunk;
    }, /first audio timed out/);
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  }
});

test('hosted TTS streams binary response bytes', async () => {
  const { server, baseURL } = await listen((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer exec-token');
    res.writeHead(200, { 'content-type': 'audio/L16' });
    res.write(Buffer.from([1, 2]));
    res.end(Buffer.from([3, 4]));
  });
  try {
    const client = new HostedInferenceClient({ baseURL, tokens });
    const chunks = [];
    for await (const chunk of client.tts('hello', {
      provider: 'cartesia',
      model: 'sonic-3.5',
      voice: 'v',
      format: 'pcm16k',
    }))
      chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks), Buffer.from([1, 2, 3, 4]));
  } finally {
    server.close();
    await once(server, 'close');
  }
});
