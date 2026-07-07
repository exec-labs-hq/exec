/**
 * ElevenLabs Flash TTS connector (PRD §6.4 MVP, §11).
 *
 * Streams narration text in and encoded-audio chunks out. Output format is
 * configurable: MP3 by default (available on every account tier) or raw
 * 16 kHz PCM (`pcm_16000`, paid tiers) which skips MP3 decoding in the audio
 * engine. `playFormat` reports the matching engine `play_begin` format so the
 * dialogue loop always tells voxd the right decoder to use.
 * Data flow: narration text → ElevenLabs API → audio chunks → engine.play.
 *
 * Requires `@elevenlabs/elevenlabs-js` + `ELEVENLABS_API_KEY`. Falls back to
 * silent no-op streaming if unavailable, so the loop never crashes.
 */

import { createRequire } from 'node:module';
import type { PlayFormat } from '../../protocol/engine.js';
import type { TTSConnector } from './TTSConnector.js';

const require = createRequire(import.meta.url);

/** ElevenLabs output format usable with vox (see constructor for the gate). */
export const DEFAULT_OUTPUT_FORMAT = 'mp3_44100_128';

/** Normalize whatever the SDK returns (async-iterable | web ReadableStream |
 * Node Readable) into an async iterator of Buffers. */
async function* toChunks(stream: any): AsyncGenerator<Buffer> {
  if (stream == null) return;
  if (typeof stream[Symbol.asyncIterator] === 'function') {
    for await (const c of stream) yield Buffer.isBuffer(c) ? c : Buffer.from(c);
    return;
  }
  if (typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      if (value) yield Buffer.isBuffer(value) ? value : Buffer.from(value);
    }
  }
}

export class ElevenLabsTTS implements TTSConnector {
  private client: any = null;
  private cancelled = false;
  private readonly outputFormat: string;

  constructor(
    private voiceId = 'EXAVITQu4vr4xnSDxMaL',
    private modelId = 'eleven_flash_v2_5',
    outputFormat: string = DEFAULT_OUTPUT_FORMAT,
  ) {
    // The audio engine decodes exactly two encodings (protocol PlayFormat):
    // MP3 and raw 16 kHz PCM. Any other requested format (e.g. pcm_44100)
    // would play as noise, so unsupported values fall back to the MP3
    // default — which also works on the free tier.
    this.outputFormat =
      outputFormat === 'pcm_16000' || outputFormat.startsWith('mp3_')
        ? outputFormat
        : DEFAULT_OUTPUT_FORMAT;
    const key = process.env.ELEVENLABS_API_KEY;
    if (!key) return;
    try {
      const mod = require('@elevenlabs/elevenlabs-js');
      const ElevenLabsClient = mod.ElevenLabsClient ?? mod.default;
      this.client = new ElevenLabsClient({ apiKey: key });
    } catch {
      this.client = null;
    }
  }

  /** The engine `play_begin` format matching this connector's audio encoding —
   * the dialogue loop passes it to `engine.play` so voxd decodes correctly. */
  get playFormat(): PlayFormat {
    return this.outputFormat === 'pcm_16000' ? 'pcm16k' : 'mp3';
  }

  async *synthesizeStream(text: AsyncIterator<string>): AsyncIterator<Buffer> {
    this.cancelled = false;
    if (this.client === null) {
      let r = await text.next();
      while (!r.done) {
        if (this.cancelled) return;
        r = await text.next();
      }
      return;
    }
    let r = await text.next();
    while (!r.done) {
      if (this.cancelled) return;
      try {
        const stream = await this.client.textToSpeech.convert(this.voiceId, {
          text: r.value,
          modelId: this.modelId,
          outputFormat: this.outputFormat,
        });
        for await (const audio of toChunks(stream)) {
          if (this.cancelled) return;
          yield audio;
        }
      } catch {
        // Surface nothing audible rather than crashing the loop.
        return;
      }
      r = await text.next();
    }
  }

  async cancel(): Promise<void> {
    this.cancelled = true;
  }
}
