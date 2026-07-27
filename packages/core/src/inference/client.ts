import WebSocket from 'ws';
import type { ChatRequest, ProviderEvent } from '../providers/Provider.js';
import type { Transcript } from '../voice/stt/STTConnector.js';
import { AsyncQueue } from '../core/asyncQueue.js';

export interface AccessTokenSource {
  require(minValiditySeconds?: number, timeoutMs?: number): Promise<{ token: string }>;
}

export class EnvironmentAccessTokenSource implements AccessTokenSource {
  async require(): Promise<{ token: string }> {
    const token = process.env.EXEC_ACCESS_TOKEN;
    if (!token) throw new Error('EXEC_ACCESS_TOKEN is required for standalone hosted inference');
    return { token };
  }
}

export interface HostedInferenceOptions {
  baseURL: string;
  tokens: AccessTokenSource;
  connectTimeoutMs?: number;
  firstEventTimeoutMs?: number;
  idleTimeoutMs?: number;
  hardTimeoutMs?: number;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_FIRST_EVENT_TIMEOUT_MS = 20_000;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_HARD_TIMEOUT_MS = 5 * 60_000;
const MAX_WS_BUFFERED_BYTES = 4 * 1024 * 1024;

function timeoutError(phase: string): Error {
  return new Error(`Hosted inference ${phase} timed out`);
}

async function promiseWithDeadline<T>(promise: Promise<T>, timeoutMs: number, phase: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(timeoutError(phase)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function nextWithDeadline<T>(
  next: Promise<IteratorResult<T>>,
  timeoutMs: number,
  phase: string,
): Promise<IteratorResult<T>> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      next,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(timeoutError(phase)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function requestController(parent: AbortSignal | undefined, hardTimeoutMs: number): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const onAbort = (): void => controller.abort(parent?.reason);
  parent?.addEventListener('abort', onAbort, { once: true });
  const hard = setTimeout(() => controller.abort(timeoutError('hard deadline')), hardTimeoutMs);
  return {
    controller,
    cleanup: () => {
      clearTimeout(hard);
      parent?.removeEventListener('abort', onAbort);
    },
  };
}

export class HostedInferenceClient {
  readonly baseURL: string;
  private readonly connectTimeoutMs: number;
  private readonly firstEventTimeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly hardTimeoutMs: number;
  constructor(private readonly opts: HostedInferenceOptions) {
    this.baseURL = opts.baseURL.replace(/\/$/, '');
    this.connectTimeoutMs = opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.firstEventTimeoutMs = opts.firstEventTimeoutMs ?? DEFAULT_FIRST_EVENT_TIMEOUT_MS;
    this.idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.hardTimeoutMs = opts.hardTimeoutMs ?? DEFAULT_HARD_TIMEOUT_MS;
  }

  async validate(): Promise<boolean> {
    try {
      const token = await this.opts.tokens.require(30, this.connectTimeoutMs);
      const response = await fetch(`${this.baseURL}/v1/me`, {
        headers: { Authorization: `Bearer ${token.token}` },
        signal: AbortSignal.timeout(5000),
      });
      const ok = response.ok;
      await response.body?.cancel();
      return ok;
    } catch {
      return false;
    }
  }

  async *completion(provider: string, req: ChatRequest): AsyncIterable<ProviderEvent> {
    const token = await this.opts.tokens.require(30, this.connectTimeoutMs);
    const lifecycle = requestController(req.signal, this.hardTimeoutMs);
    let stream: AsyncIterator<SSEEvent> | undefined;
    try {
      const response = await promiseWithDeadline(
        fetch(`${this.baseURL}/v1/inference/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token.token}`,
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
          body: JSON.stringify({
            provider,
            model: req.model,
            system: req.system,
            messages: req.messages,
            tools: req.tools,
            max_tokens: req.maxTokens,
            thinking: req.thinking,
            thinking_budget: req.thinkingBudget,
            thread_id: req.threadId,
          }),
          signal: lifecycle.controller.signal,
        }),
        this.connectTimeoutMs,
        'connection',
      );
      if (!response.ok || !response.body) throw await publicHTTPError(response);
      stream = parseSSE(response.body)[Symbol.asyncIterator]();
      let first = true;
      let done = false;
      while (true) {
        const item = await nextWithDeadline(
          stream.next(),
          first ? this.firstEventTimeoutMs : this.idleTimeoutMs,
          first ? 'first event' : 'stream idle',
        );
        if (item.done) break;
        first = false;
        const event = item.value;
        if (event.type === 'message') yield JSON.parse(event.data) as ProviderEvent;
        else if (event.type === 'error') throw new Error('Hosted inference stream failed');
        else if (event.type === 'done') { done = true; break; }
      }
      if (!done) throw new Error('Hosted inference stream ended before done');
    } finally {
      lifecycle.controller.abort();
      lifecycle.cleanup();
      await stream?.return?.();
    }
  }

  async *stt(
    pcm: AsyncIterator<Buffer>,
    provider: string,
    model: string,
    language: string,
  ): AsyncIterable<Transcript> {
    const token = await this.opts.tokens.require(30, this.connectTimeoutMs);
    const url = new URL('/v1/inference/stt', this.baseURL);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${token.token}` } });
    const queue = new AsyncQueue<Transcript | Error | null>();
    const opened = new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    ws.on('message', (raw, isBinary) => {
      if (isBinary) return;
      try {
        const event = JSON.parse(raw.toString()) as any;
        if (event.type === 'transcript')
          queue.put({
            text: String(event.text ?? ''),
            isFinal: Boolean(event.final),
            confidence: Number(event.confidence ?? 0),
          });
        else if (event.type === 'done') queue.put(null);
        else if (event.type === 'error') queue.put(new Error('Hosted transcription failed'));
      } catch {
        queue.put(new Error('Invalid hosted transcription event'));
      }
    });
    ws.on('error', (e) => queue.put(e instanceof Error ? e : new Error(String(e))));
    ws.on('close', () => queue.put(null));
    const hardTimer = setTimeout(() => {
      queue.put(timeoutError('hard deadline'));
      ws.terminate();
    }, this.hardTimeoutMs);
    try {
      await promiseWithDeadline(opened, this.connectTimeoutMs, 'connection');
    } catch (error) {
      clearTimeout(hardTimer);
      ws.terminate();
      throw error;
    }
    ws.send(
      JSON.stringify({
        type: 'start',
        provider,
        model,
        audio: { encoding: 'pcm_s16le', sample_rate: 16000, channels: 1 },
        language,
      }),
    );
    void (async () => {
      try {
        let item = await pcm.next();
        while (!item.done) {
          if (ws.readyState !== WebSocket.OPEN) return;
          if (ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) {
            queue.put(new Error('Hosted transcription input is backpressured'));
            ws.terminate();
            return;
          }
          ws.send(item.value);
          item = await pcm.next();
        }
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'input_end' }));
      } catch (e) {
        queue.put(e instanceof Error ? e : new Error(String(e)));
        ws.close();
      }
    })();
    try {
      let first = true;
      while (true) {
        const item = await promiseWithDeadline(
          queue.get(),
          first ? this.firstEventTimeoutMs : this.idleTimeoutMs,
          first ? 'first event' : 'stream idle',
        );
        if (item === null) return;
        if (item instanceof Error) throw item;
        first = false;
        yield item;
      }
    } finally {
      clearTimeout(hardTimer);
      ws.close();
      await pcm.return?.();
    }
  }

  async *tts(
    text: string,
    request: { provider: string; model: string; voice: string; format: string },
    signal?: AbortSignal,
  ): AsyncIterable<Buffer> {
    const token = await this.opts.tokens.require(30, this.connectTimeoutMs);
    const lifecycle = requestController(signal, this.hardTimeoutMs);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await promiseWithDeadline(fetch(`${this.baseURL}/v1/inference/tts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...request, text }),
        signal: lifecycle.controller.signal,
      }), this.connectTimeoutMs, 'connection');
      if (!response.ok || !response.body) throw await publicHTTPError(response);
      reader = response.body.getReader();
      let first = true;
      while (true) {
        const { done, value } = await promiseWithDeadline(
          reader.read(),
          first ? this.firstEventTimeoutMs : this.idleTimeoutMs,
          first ? 'first audio' : 'stream idle',
        );
        if (done) return;
        if (value?.byteLength) {
          first = false;
          yield Buffer.from(value);
        }
      }
    } finally {
      lifecycle.controller.abort();
      lifecycle.cleanup();
      await reader?.cancel().catch(() => undefined);
      reader?.releaseLock();
    }
  }
}

async function publicHTTPError(response: Response): Promise<Error> {
  let code = `http_${response.status}`;
  try {
    const value = (await response.json()) as any;
    code = String(value?.error?.code ?? code);
  } catch {
    // Non-JSON and malformed provider responses intentionally retain only the
    // stable HTTP-derived code; arbitrary response bodies are never exposed.
  }
  return new Error(`Hosted inference failed (${code})`);
}

type SSEEvent = { type: string; data: string };
async function* parseSSE(body: ReadableStream<Uint8Array>): AsyncIterable<SSEEvent> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
      if (buffer.length > 1 << 20) throw new Error('Hosted SSE buffer is too large');
      let split;
      while ((split = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const block = buffer.slice(0, split);
        const sep = buffer.slice(split).startsWith('\r\n') ? 4 : 2;
        buffer = buffer.slice(split + sep);
        let type = 'message',
          data = '';
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('event:')) type = line.slice(6).trim();
          else if (line.startsWith('data:')) data += (data ? '\n' : '') + line.slice(5).trimStart();
        }
        if (data.length > 1 << 20) throw new Error('Hosted SSE event is too large');
        if (data) yield { type, data };
      }
      if (done) break;
    }
    if (buffer.trim()) throw new Error('Incomplete hosted SSE event');
  } finally {
    reader.releaseLock();
  }
}
