/**
 * Cartesia Sonic TTS connector.
 *
 * What: streams text to Cartesia's /tts/sse endpoint and yields raw 16 kHz
 * PCM chunks that voxd's pcm16k decoder accepts with zero decode work.
 * Why: Cartesia Sonic-3.5 has ~30ms TTFB vs ElevenLabs Flash's ~150ms, and
 * raw PCM output skips the MP3 decode step in voxd entirely.
 * How it fits: implements TTSConnector; factory.ts selects it when
 * cfg.tts === 'cartesia'. Data flow:
 *   SentenceBuffer text chunks → synthesizeStream → Cartesia SSE →
 *   base64 PCM chunks → Buffer → engine.play (pcm16k).
 *
 * Output format sent to Cartesia: container=raw, encoding=pcm_s16le,
 * sample_rate=16000 — matches voxd's SAMPLE_RATE exactly so no resampling
 * happens anywhere in the chain.
 */

import { request } from 'node:https';
import type { PlayFormat } from '../../protocol/engine.js';
import type { TTSConnector } from './TTSConnector.js';

const CARTESIA_HOST = 'api.cartesia.ai';
const CARTESIA_SSE_PATH = '/tts/sse';
const CARTESIA_VERSION = '2026-03-01';

/** Cartesia output format: raw 16 kHz s16le PCM, matching voxd's pcm16k. */
const OUTPUT_FORMAT = {
  container: 'raw',
  encoding: 'pcm_s16le',
  sample_rate: 16_000,
} as const;

/** Tuning knobs forwarded from VoxConfig. */
export interface CartesiaTTSOptions {
  voiceId: string;
  modelId: string;
  /** Speed multiplier (1 = normal). */
  speed?: number;
  /** Volume multiplier (1 = normal). */
  volume?: number;
}

/**
 * Cartesia TTS connector. One instance per session; cancel() is
 * per-synthesis (the instance is reused across turns).
 */
export class CartesiaTTS implements TTSConnector {
  /** voxd play format: raw 16 kHz PCM, no decode needed. */
  readonly playFormat: PlayFormat = 'pcm16k';

  private cancelled = false;
  private readonly voiceId: string;
  private readonly modelId: string;
  private readonly speed: number;
  private readonly volume: number;

  constructor(opts: CartesiaTTSOptions) {
    this.voiceId = opts.voiceId;
    this.modelId = opts.modelId;
    this.speed = opts.speed ?? 1;
    this.volume = opts.volume ?? 1;
  }

  async cancel(): Promise<void> {
    this.cancelled = true;
  }

  // --- synthesis -------------------------------------------------------

  /**
   * Synthesize one or more text chunks. Each chunk from the SentenceBuffer
   * becomes one Cartesia SSE request. Yields raw PCM Buffers as chunks
   * arrive from the network — the engine starts playing before synthesis
   * is complete.
   */
  async *synthesizeStream(text: AsyncIterator<string>): AsyncIterator<Buffer> {
    this.cancelled = false;
    const apiKey = process.env.CARTESIA_API_KEY;
    if (!apiKey) {
      // No key: drain the text iterator silently (same fail-open as
      // ElevenLabsTTS) so the dialogue loop never crashes.
      await drainIterator(text);
      return;
    }

    let chunk = await text.next();
    while (!chunk.done) {
      if (this.cancelled) return;
      const textValue = chunk.value.trim();
      if (textValue) {
        yield* this.synthesizeOne(textValue, apiKey);
      }
      if (this.cancelled) return;
      chunk = await text.next();
    }
  }

  // --- per-chunk SSE request -------------------------------------------

  /**
   * Open one SSE request for `text`, yield PCM Buffer chunks as they
   * arrive. Cartesia sends events of shape:
   *   data: {"type":"chunk","data":"<base64>","step_time":0.03,...}
   *   data: {"type":"done",...}
   * We decode the base64 audio and yield it directly to the engine.
   */
  private async *synthesizeOne(text: string, apiKey: string): AsyncGenerator<Buffer> {
    const body = JSON.stringify({
      model_id: this.modelId,
      transcript: text,
      voice: { mode: 'id', id: this.voiceId },
      output_format: OUTPUT_FORMAT,
      generation_config: { speed: this.speed, volume: this.volume },
      stream: true,
    });

    const chunks = await openSSEStream(apiKey, body);

    for await (const line of chunks) {
      if (this.cancelled) return;
      // SSE lines start with "data: " — skip everything else (comments,
      // event:, id: lines we don't use).
      if (!line.startsWith('data: ')) continue;
      const raw = line.slice('data: '.length).trim();
      if (!raw || raw === '[DONE]') continue;

      let event: CartesiaEvent;
      try {
        event = JSON.parse(raw) as CartesiaEvent;
      } catch {
        continue; // malformed line — skip
      }

      if (event.type === 'chunk' && event.data) {
        // data is base64-encoded raw PCM — decode straight to Buffer.
        yield Buffer.from(event.data, 'base64');
      } else if (event.type === 'done') {
        return;
      } else if (event.type === 'error') {
        // Surface errors via thrown exception so the dialogue loop's
        // catch block logs them the same way as other TTS failures.
        throw new Error(`Cartesia error: ${JSON.stringify(event)}`);
      }
    }
  }
}

// --- SSE transport -----------------------------------------------------------

/** Shape of a Cartesia SSE data event (only fields we use). */
interface CartesiaEvent {
  type: 'chunk' | 'done' | 'error' | 'timestamps';
  /** Base64-encoded audio, present on "chunk" events only. */
  data?: string;
  status_code?: number;
  /** Human-readable error detail, present on "error" events. */
  error?: string;
}

/**
 * Open an HTTPS POST to the Cartesia SSE endpoint and return an async
 * iterable of raw text lines from the response stream. The iterable ends
 * when the connection closes. Uses node:https directly (no extra deps)
 * exactly like deepgramSTT.ts does for its WebSocket transport.
 */
async function openSSEStream(apiKey: string, body: string): Promise<AsyncIterable<string>> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: CARTESIA_HOST,
        path: CARTESIA_SSE_PATH,
        method: 'POST',
        headers: {
          'X-API-Key': apiKey,
          'Cartesia-Version': CARTESIA_VERSION,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 400) {
          // Collect the error body so we can surface a useful message.
          const errorChunks: Buffer[] = [];
          res.on('data', (d: Buffer) => errorChunks.push(d));
          res.on('end', () => {
            const msg = Buffer.concat(errorChunks).toString('utf-8').slice(0, 200);
            reject(new Error(`Cartesia HTTP ${res.statusCode}: ${msg}`));
          });
          return;
        }
        resolve(parseSSELines(res));
      },
    );

    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

/**
 * Turn a Node.js readable stream (the HTTP response) into an async
 * iterable of text lines. Handles chunk boundaries so a line split across
 * two network packets is always delivered whole.
 */
async function* parseSSELines(stream: NodeJS.ReadableStream): AsyncGenerator<string> {
  let buffer = '';
  for await (const chunk of stream) {
    buffer += typeof chunk === 'string' ? chunk : (chunk as Buffer).toString('utf-8');
    // SSE lines are separated by '\n'. A blank line separates events —
    // we yield each non-empty line individually.
    const parts = buffer.split('\n');
    // Keep the last part in the buffer — it may be incomplete.
    buffer = parts.pop() ?? '';
    for (const line of parts) {
      if (line.trim()) yield line;
    }
  }
  // Flush whatever remains if the stream ended mid-line.
  if (buffer.trim()) yield buffer;
}

/** Drain an async iterator without processing its values. */
async function drainIterator(it: AsyncIterator<unknown>): Promise<void> {
  let r = await it.next();
  while (!r.done) r = await it.next();
}
