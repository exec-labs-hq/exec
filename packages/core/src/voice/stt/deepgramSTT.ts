/**
 * Deepgram streaming STT connector (the default `stt: deepgram` config).
 *
 * Streams the engine's 16 kHz mic frames to Deepgram over WebSocket and
 * yields interim + final transcripts as they arrive — the low-latency STT
 * path (OpenAI Whisper, the alternative, only transcribes after capture
 * ends). Missing key or WebSocket support degrades to a silent no-op stream
 * so the dialogue loop never crashes.
 * Data flow: `dialogue.ts capture queue → transcribeStream → Deepgram ws →
 * Transcript{text,isFinal} → composer partial / runTurn`.
 */

import { AsyncQueue } from '../../core/asyncQueue.js';
import { SAMPLE_RATE } from '../../protocol/engine.js';
import type { STTConnector, Transcript } from './STTConnector.js';
import { request } from 'node:https';
import { randomBytes } from 'node:crypto';

const DEFAULT_URL = 'wss://api.deepgram.com/v1/listen';
/** After our Finalize, wait this long for the final transcript before
 * closing anyway — a hung close would stall the turn dispatch. */
const FINALIZE_WAIT_MS = 1200;

/** Connector tuning, straight from VoxConfig's `deepgram*` keys. */
export interface DeepgramSTTOptions {
  /** Deepgram model name. Default `nova-3`. */
  model?: string;
  /** BCP-47 language hint. Default `en`. */
  language?: string;
  /** Deepgram-side endpointing window (ms of silence before it marks a
   * result `speech_final`); values ≤ 0 omit the parameter so Deepgram's own
   * default applies. Default 300. */
  endpointingMs?: number;
  /** Opt out of Deepgram's model-improvement program (share no audio).
   * Default true. */
  mipOptOut?: boolean;
  /** WebSocket endpoint override (tests / self-hosted). */
  url?: string;
}

type QueueItem = Transcript | Error | null;

/**
 * Deepgram streaming STT adapter.
 *
 * Auth uses Deepgram's `token` WebSocket subprotocol so this works with the
 * built-in Node WebSocket, which does not expose custom request headers.
 */
export class DeepgramSTT implements STTConnector {
  constructor(private opts: DeepgramSTTOptions = {}) {}

  async *transcribeStream(pcm: AsyncIterator<Buffer>): AsyncIterator<Transcript> {
    const apiKey = process.env.DEEPGRAM_API_KEY;
    const WebSocketCtor = (globalThis as { WebSocket?: unknown }).WebSocket as
      (new (url: string, protocols?: string | string[]) => DeepgramSocket) | undefined;

    if (!apiKey || !WebSocketCtor) {
      await drain(pcm);
      return;
    }

    const out = new AsyncQueue<QueueItem>();
    const ws = new WebSocketCtor(this.url(), ['token', apiKey]);
    let finalized = false;
    let ended = false;
    let finalizeTimer: NodeJS.Timeout | null = null;

    const finish = (item: QueueItem = null) => {
      if (ended) return;
      ended = true;
      if (finalizeTimer) clearTimeout(finalizeTimer);
      out.put(item);
    };

    ws.onopen = () => {
      void this.sendAudio(ws, pcm, () => {
        finalized = true;
        safeSend(ws, JSON.stringify({ type: 'Finalize' }));
        finalizeTimer = setTimeout(() => closeDeepgramStream(ws), FINALIZE_WAIT_MS);
      }).catch((err: unknown) => finish(toError(err)));
    };
    ws.onerror = (event?: DeepgramErrorEvent) => {
      void deepgramSocketError(event, this.url(), apiKey).then((err) => finish(err));
    };
    ws.onclose = () => finish();
    ws.onmessage = (event: DeepgramMessageEvent) => {
      const transcript = parseTranscript(event.data);
      if (!transcript) return;
      out.put(transcript);
      if (finalized && transcript.isFinal) closeDeepgramStream(ws);
    };

    while (true) {
      const item = await out.get();
      if (item === null) return;
      if (item instanceof Error) throw item;
      yield item;
    }
  }

  private url(): string {
    const params = new URLSearchParams({
      model: this.opts.model ?? 'nova-3',
      language: this.opts.language ?? 'en',
      encoding: 'linear16',
      sample_rate: String(SAMPLE_RATE),
      channels: '1',
      interim_results: 'true',
      smart_format: 'true',
    });
    const endpointing = this.opts.endpointingMs ?? 300;
    if (endpointing > 0) params.set('endpointing', String(endpointing));
    if (this.opts.mipOptOut ?? true) params.set('mip_opt_out', 'true');
    return `${this.opts.url ?? DEFAULT_URL}?${params.toString()}`;
  }

  private async sendAudio(
    ws: DeepgramSocket,
    pcm: AsyncIterator<Buffer>,
    onDone: () => void,
  ): Promise<void> {
    let r = await pcm.next();
    while (!r.done) {
      if (ws.readyState !== 1) return;
      safeSend(ws, r.value);
      r = await pcm.next();
    }
    onDone();
  }
}

interface DeepgramSocket {
  readyState: number;
  onopen: (() => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
  onmessage: ((event: DeepgramMessageEvent) => void) | null;
  send(data: Buffer | string): void;
  close(): void;
}

interface DeepgramMessageEvent {
  data: unknown;
}

interface DeepgramErrorEvent {
  message?: string;
  error?: unknown;
}

function parseTranscript(raw: unknown): Transcript | null {
  const data = parseJson(raw);
  if (!data || data.type !== 'Results') return null;
  const alt = data.channel?.alternatives?.[0];
  const text = String(alt?.transcript ?? '').trim();
  if (!text) return null;
  return {
    text,
    isFinal: Boolean(data.is_final || data.speech_final),
    confidence: Number(alt?.confidence ?? 0),
  };
}

function parseJson(raw: unknown): Record<string, any> | null {
  try {
    if (typeof raw === 'string') return JSON.parse(raw) as Record<string, any>;
    if (Buffer.isBuffer(raw)) return JSON.parse(raw.toString('utf-8')) as Record<string, any>;
    if (raw instanceof ArrayBuffer) {
      return JSON.parse(Buffer.from(raw).toString('utf-8')) as Record<string, any>;
    }
    if (ArrayBuffer.isView(raw)) {
      return JSON.parse(
        Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf-8'),
      ) as Record<string, any>;
    }
  } catch {
    return null;
  }
  return null;
}

function safeSend(ws: DeepgramSocket, data: Buffer | string): void {
  try {
    if (ws.readyState === 1) ws.send(data);
  } catch {
    /* socket already closing */
  }
}

function safeClose(ws: DeepgramSocket): void {
  try {
    if (ws.readyState === 1) ws.close();
  } catch {
    /* socket already closed */
  }
}

function closeDeepgramStream(ws: DeepgramSocket): void {
  safeSend(ws, JSON.stringify({ type: 'CloseStream' }));
  safeClose(ws);
}

async function drain(pcm: AsyncIterator<Buffer>): Promise<void> {
  let r = await pcm.next();
  while (!r.done) r = await pcm.next();
}

function toError(err: unknown): Error {
  if (err instanceof Error) return err;
  return new Error(String(err));
}

async function deepgramSocketError(
  event: DeepgramErrorEvent | undefined,
  url: string,
  apiKey: string,
): Promise<Error> {
  const inner = event?.error;
  const primary =
    inner instanceof Error
      ? inner.message
      : event?.message
        ? event.message
        : inner
          ? String(inner)
          : '';
  const diagnosis = await diagnoseHandshake(url, apiKey);
  if (diagnosis) {
    const suffix = primary ? ` (${primary})` : '';
    return new Error(`Deepgram WebSocket error: ${diagnosis}${suffix}`);
  }
  if (inner instanceof Error) return new Error(`Deepgram WebSocket error: ${inner.message}`);
  if (event?.message) return new Error(`Deepgram WebSocket error: ${event.message}`);
  if (inner) return new Error(`Deepgram WebSocket error: ${String(inner)}`);
  return new Error('Deepgram WebSocket error');
}

function diagnoseHandshake(url: string, apiKey: string): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: string | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const wsUrl = new URL(url);
    const path = `${wsUrl.pathname}${wsUrl.search}`;
    const req = request(
      {
        host: wsUrl.host,
        path,
        method: 'GET',
        headers: {
          Authorization: `Token ${apiKey}`,
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        },
        timeout: 1200,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf-8').trim();
          done(formatHandshakeFailure(res.statusCode ?? 0, res.statusMessage ?? '', body));
        });
      },
    );
    req.on('upgrade', (_res, socket) => {
      socket.destroy();
      done(null);
    });
    req.on('timeout', () => {
      req.destroy();
      done(null);
    });
    req.on('error', () => done(null));
    req.end();
  });
}

function formatHandshakeFailure(status: number, statusText: string, body: string): string {
  const parsed = parseJson(body);
  const code = typeof parsed?.err_code === 'string' ? parsed.err_code : '';
  const msg = typeof parsed?.err_msg === 'string' ? parsed.err_msg : body;
  const requestId =
    typeof parsed?.request_id === 'string' ? ` request_id=${parsed.request_id}` : '';
  return `handshake rejected (${status} ${statusText}) ${code} ${msg}${requestId}`.trim();
}
