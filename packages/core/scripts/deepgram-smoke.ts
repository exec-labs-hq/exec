import { loadRepoDotenv } from '../src/env.js';
import { SAMPLE_RATE } from '../src/protocol/engine.js';
import { request } from 'node:https';
import { randomBytes } from 'node:crypto';

loadRepoDotenv();

const apiKey = process.env.DEEPGRAM_API_KEY;
if (!apiKey) {
  console.error('DEEPGRAM_API_KEY is not set.');
  process.exit(1);
}

const durationMs = Number(
  process.argv.find((a) => a.startsWith('--duration-ms='))?.split('=')[1] ?? 1500,
);
const model = process.env.DEEPGRAM_MODEL ?? 'nova-3';
const language = process.env.DEEPGRAM_LANGUAGE ?? 'en';
const endpointing = process.env.DEEPGRAM_ENDPOINTING_MS ?? '300';
const mipOptOut = process.env.DEEPGRAM_MIP_OPT_OUT ?? 'true';

const params = new URLSearchParams({
  model,
  language,
  encoding: 'linear16',
  sample_rate: String(SAMPLE_RATE),
  channels: '1',
  interim_results: 'true',
  smart_format: 'true',
  endpointing,
  mip_opt_out: mipOptOut,
});

const url = `wss://api.deepgram.com/v1/listen?${params.toString()}`;

console.log(
  `Deepgram smoke: model=${model} language=${language} endpointing=${endpointing} mip_opt_out=${mipOptOut}`,
);
console.log(`Deepgram key: ${mask(apiKey)}`);

const preflight = await diagnoseHandshake(url, apiKey);
if (preflight) {
  console.error(`HANDSHAKE ${preflight}`);
  process.exit(2);
}

const started = Date.now();
const ws = new WebSocket(url, ['token', apiKey]);

let opened = false;
let interval: NodeJS.Timeout | null = null;
let finalizeTimer: NodeJS.Timeout | null = null;
let sawMessage = false;

ws.addEventListener('open', () => {
  opened = true;
  console.log(`OPEN after ${Date.now() - started}ms`);
  const silence = Buffer.alloc(Math.floor(SAMPLE_RATE * 0.1) * 2);
  interval = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) ws.send(silence);
  }, 100);
  setTimeout(() => {
    if (interval) clearInterval(interval);
    if (ws.readyState === WebSocket.OPEN) {
      console.log('SEND Finalize');
      ws.send(JSON.stringify({ type: 'Finalize' }));
    }
    finalizeTimer = setTimeout(() => {
      if (ws.readyState === WebSocket.OPEN) {
        console.log('SEND CloseStream');
        ws.send(JSON.stringify({ type: 'CloseStream' }));
        ws.close();
      }
    }, 1000);
  }, durationMs);
});

ws.addEventListener('message', async (event) => {
  sawMessage = true;
  const text = await dataToText(event.data);
  console.log(`MESSAGE ${text}`);
});

ws.addEventListener('error', (event) => {
  console.error(`ERROR ${describeError(event)}`);
});

ws.addEventListener('close', (event) => {
  if (interval) clearInterval(interval);
  if (finalizeTimer) clearTimeout(finalizeTimer);
  console.log(
    `CLOSE code=${event.code} reason=${event.reason || '(empty)'} clean=${event.wasClean}`,
  );
  if (!opened) process.exitCode = 2;
  else if (!sawMessage) process.exitCode = 3;
});

setTimeout(() => {
  if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
    console.error('TIMEOUT waiting for Deepgram close');
    ws.close();
    process.exitCode = 4;
  }
}, durationMs + 5000);

function mask(key: string): string {
  return key.length <= 8 ? '***' : `${key.slice(0, 4)}...${key.slice(-4)}`;
}

async function dataToText(data: unknown): Promise<string> {
  if (typeof data === 'string') return data;
  if (data instanceof Blob) return data.text();
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf-8');
  if (ArrayBuffer.isView(data))
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf-8');
  return String(data);
}

function describeError(event: Event): string {
  const e = event as Event & { message?: string; error?: unknown };
  if (e.error instanceof Error) return e.error.message;
  if (e.error) return String(e.error);
  return e.message ?? 'unknown WebSocket error';
}

function diagnoseHandshake(url: string, key: string): Promise<string | null> {
  return new Promise((resolve) => {
    const wsUrl = new URL(url);
    const req = request(
      {
        host: wsUrl.host,
        path: `${wsUrl.pathname}${wsUrl.search}`,
        method: 'GET',
        headers: {
          Authorization: `Token ${key}`,
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        },
        timeout: 5000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf-8').trim();
          resolve(formatHandshakeFailure(res.statusCode ?? 0, res.statusMessage ?? '', body));
        });
      },
    );
    req.on('upgrade', (_res, socket) => {
      socket.destroy();
      resolve(null);
    });
    req.on('timeout', () => {
      req.destroy();
      resolve('timed out');
    });
    req.on('error', (err) => resolve(`failed: ${err.message}`));
    req.end();
  });
}

function formatHandshakeFailure(status: number, statusText: string, body: string): string {
  try {
    const parsed = JSON.parse(body) as { err_code?: string; err_msg?: string; request_id?: string };
    const requestId = parsed.request_id ? ` request_id=${parsed.request_id}` : '';
    return `rejected (${status} ${statusText}) ${parsed.err_code ?? ''} ${parsed.err_msg ?? body}${requestId}`.trim();
  } catch {
    return `rejected (${status} ${statusText}) ${body}`.trim();
  }
}
