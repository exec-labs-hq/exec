import type { PlayFormat } from '../protocol/engine.js';
import type { STTConnector, Transcript } from '../voice/stt/STTConnector.js';
import type { TTSConnector } from '../voice/tts/TTSConnector.js';
import { HostedInferenceClient } from './client.js';

export class HostedSTT implements STTConnector {
  constructor(
    private client: HostedInferenceClient,
    private provider: string,
    private model: string,
    private language: string,
  ) {}
  transcribeStream(pcm: AsyncIterator<Buffer>): AsyncIterator<Transcript> {
    return this.client.stt(pcm, this.provider, this.model, this.language)[Symbol.asyncIterator]();
  }
}

export class HostedTTS implements TTSConnector {
  readonly playFormat: PlayFormat;
  private abort: AbortController | null = null;
  constructor(
    private client: HostedInferenceClient,
    private provider: string,
    private model: string,
    private voice: string,
    format: PlayFormat,
  ) {
    this.playFormat = format;
  }
  async cancel(): Promise<void> {
    this.abort?.abort();
    this.abort = null;
  }
  async *synthesizeStream(text: AsyncIterator<string>): AsyncIterator<Buffer> {
    this.abort = new AbortController();
    try {
      let item = await text.next();
      while (!item.done) {
        const value = item.value.trim();
        if (value) {
          for await (const chunk of this.client.tts(
            value,
            {
              provider: this.provider,
              model: this.model,
              voice: this.voice,
              format: this.playFormat,
            },
            this.abort.signal,
          ))
            yield chunk;
        }
        item = await text.next();
      }
    } finally {
      this.abort = null;
    }
  }
}
