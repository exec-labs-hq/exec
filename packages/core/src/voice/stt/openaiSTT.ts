/**
 * OpenAI Whisper STT connector (cloud, MVP) — PRD §6.4.
 *
 * The TS UI guide suggests cloud STT for the MVP (local STT is Python-native).
 * We use the OpenAI transcription API since the user already has an OpenAI key.
 *
 * For hold/tap-to-talk the mic buffer is finalized on stop, so this connector
 * collects the full PCM utterance, wraps it as a WAV, and transcribes once,
 * yielding a single final Transcript. Streaming partials are a v1 concern.
 *
 * Requires `openai` + `OPENAI_API_KEY`. Without a key it yields nothing, so the
 * loop never crashes.
 */

import { createRequire } from 'node:module';
import { SAMPLE_RATE } from '../../protocol/engine.js';
import type { STTConnector, Transcript } from './STTConnector.js';

const require = createRequire(import.meta.url);
const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

/** Wrap raw s16le mono PCM into a minimal WAV container. */
function pcmToWav(pcm: Buffer, sampleRate = SAMPLE_RATE): Buffer {
  const header = Buffer.alloc(44);
  const dataSize = pcm.length;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // audio format = PCM
  header.writeUInt16LE(1, 22); // channels
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate (16-bit mono)
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcm]);
}

export class OpenAISTT implements STTConnector {
  private client: any = null;
  private toFile: any = null;
  private baseURL = DEFAULT_OPENAI_BASE_URL;

  constructor(private model = 'whisper-1') {
    if (!process.env.OPENAI_API_KEY) return;
    try {
      const mod = require('openai');
      const OpenAI = mod.default ?? mod;
      this.baseURL =
        process.env.VOX_STT_BASE_URL || process.env.OPENAI_STT_BASE_URL || DEFAULT_OPENAI_BASE_URL;
      this.client = new OpenAI({
        apiKey: process.env.OPENAI_API_KEY,
        // Keep STT on the real OpenAI audio API unless the user explicitly
        // points voice transcription somewhere else. This avoids inheriting an
        // OPENAI_BASE_URL used by an OpenAI-compatible brain proxy that does
        // not implement /audio/transcriptions.
        baseURL: this.baseURL,
      });
      this.toFile = mod.toFile;
    } catch {
      this.client = null;
    }
  }

  async *transcribeStream(pcm: AsyncIterator<Buffer>): AsyncIterator<Transcript> {
    const chunks: Buffer[] = [];
    let r = await pcm.next();
    while (!r.done) {
      chunks.push(r.value);
      r = await pcm.next();
    }
    if (chunks.length === 0 || this.client === null) return;

    const wav = pcmToWav(Buffer.concat(chunks));
    const file = await this.toFile(wav, 'speech.wav', { type: 'audio/wav' });
    let resp: any;
    try {
      resp = await this.client.audio.transcriptions.create({
        file,
        model: this.model,
        language: 'en',
      });
    } catch (err) {
      throw this.explainTranscriptionError(err);
    }
    const text = String(resp.text ?? '').trim();
    if (text) yield { text, isFinal: true, confidence: 1.0 };
  }

  private explainTranscriptionError(err: unknown): Error {
    const msg = err instanceof Error ? err.message : String(err);
    if (/\b404\b|Invalid URL|audio\/transcriptions/i.test(msg)) {
      return new Error(
        `OpenAI STT endpoint rejected /audio/transcriptions at ${this.baseURL}. ` +
          'Use VOX_STT=deepgram for Deepgram streaming STT, or set VOX_STT_BASE_URL to a real OpenAI-compatible transcription endpoint.',
      );
    }
    return err instanceof Error ? err : new Error(msg);
  }
}
