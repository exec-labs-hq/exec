/**
 * Voice factory + connector tests: config → provider selection, the
 * ElevenLabs output-format → engine play-format mapping, and the Deepgram
 * streaming STT adapter against a fake WebSocket (no network).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEnv, defaultConfig } from '../src/config.js';
import { createSTTConnector, createTTSConnector, createVoiceStack } from '../src/voice/factory.js';
import { DeepgramSTT } from '../src/voice/stt/deepgramSTT.js';
import { ElevenLabsTTS } from '../src/voice/tts/elevenLabsTTS.js';
import { CartesiaTTS } from '../src/voice/tts/cartesiaTTS.js';
import { OpenAISTT } from '../src/voice/stt/openaiSTT.js';

test('voice factory selects configured providers', () => {
  const cfg = defaultConfig();
  assert.ok(createSTTConnector(cfg) instanceof OpenAISTT);
  // Default TTS is now Cartesia.
  assert.ok(createTTSConnector(cfg) instanceof CartesiaTTS);

  cfg.tts = 'elevenlabs';
  assert.ok(createTTSConnector(cfg) instanceof ElevenLabsTTS);

  cfg.stt = 'deepgram';
  assert.ok(createSTTConnector(cfg) instanceof DeepgramSTT);
});

test('deepgram key auto-selects deepgram when STT is not explicit', () => {
  const oldKey = process.env.DEEPGRAM_API_KEY;
  const oldStt = process.env.VOX_STT;
  delete process.env.VOX_STT;
  process.env.DEEPGRAM_API_KEY = 'test-key';

  try {
    const cfg = applyEnv(defaultConfig());
    assert.equal(cfg.stt, 'deepgram');
  } finally {
    if (oldKey === undefined) delete process.env.DEEPGRAM_API_KEY;
    else process.env.DEEPGRAM_API_KEY = oldKey;
    if (oldStt === undefined) delete process.env.VOX_STT;
    else process.env.VOX_STT = oldStt;
  }
});

// --- TTS output format → engine play format ------------------------------------

test('elevenlabs output format maps to the matching engine play format', () => {
  // default: MP3 (every tier) → engine decodes mp3
  assert.equal(new ElevenLabsTTS().playFormat, 'mp3');
  // opt-in raw PCM → engine skips decoding
  assert.equal(new ElevenLabsTTS(undefined, undefined, 'pcm_16000').playFormat, 'pcm16k');
  // formats the engine cannot decode fall back to the MP3 default
  assert.equal(new ElevenLabsTTS(undefined, undefined, 'pcm_44100').playFormat, 'mp3');
});

test('createVoiceStack default (Cartesia) uses pcm16k play format', () => {
  // Cartesia outputs raw 16 kHz PCM — voxd skips MP3 decode entirely.
  const cfg = defaultConfig(); // tts: 'cartesia'
  assert.equal(createVoiceStack(cfg).playFormat, 'pcm16k');
});

test('createVoiceStack wires ELEVENLABS_OUTPUT_FORMAT into the play format', () => {
  const old = process.env.ELEVENLABS_OUTPUT_FORMAT;
  try {
    delete process.env.ELEVENLABS_OUTPUT_FORMAT;
    const cfg = defaultConfig();
    cfg.tts = 'elevenlabs';
    assert.equal(createVoiceStack(cfg).playFormat, 'mp3');
    process.env.ELEVENLABS_OUTPUT_FORMAT = 'pcm_16000';
    assert.equal(createVoiceStack(cfg).playFormat, 'pcm16k');
  } finally {
    if (old === undefined) delete process.env.ELEVENLABS_OUTPUT_FORMAT;
    else process.env.ELEVENLABS_OUTPUT_FORMAT = old;
  }
});

// --- deepgram streaming adapter ---------------------------------------------------

test('deepgram STT streams PCM and yields final transcript', async () => {
  const originalKey = process.env.DEEPGRAM_API_KEY;
  const originalWebSocket = (globalThis as any).WebSocket;
  process.env.DEEPGRAM_API_KEY = 'test-key';

  class FakeWebSocket {
    static instances: FakeWebSocket[] = [];
    readyState = 1;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    sent: Array<Buffer | string> = [];

    constructor(
      readonly url: string,
      readonly protocols?: string[],
    ) {
      FakeWebSocket.instances.push(this);
      setTimeout(() => this.onopen?.(), 0);
    }

    send(data: Buffer | string): void {
      this.sent.push(data);
      if (typeof data === 'string' && data.includes('Finalize')) {
        setTimeout(() => {
          this.onmessage?.({
            data: JSON.stringify({
              type: 'Results',
              is_final: true,
              channel: { alternatives: [{ transcript: 'hello vox', confidence: 0.91 }] },
            }),
          });
          this.close();
        }, 0);
      }
    }

    close(): void {
      this.readyState = 3;
      setTimeout(() => this.onclose?.(), 0);
    }
  }

  Object.defineProperty(globalThis, 'WebSocket', {
    value: FakeWebSocket,
    configurable: true,
  });

  async function* pcm(): AsyncIterator<Buffer> {
    yield Buffer.from([1, 2, 3, 4]);
  }

  try {
    const stt = new DeepgramSTT({ model: 'nova-3', endpointingMs: 250 });
    const transcripts: string[] = [];
    for await (const t of stt.transcribeStream(pcm())) transcripts.push(t.text);

    const ws = FakeWebSocket.instances[0];
    assert.ok(ws.url.includes('model=nova-3'));
    assert.ok(ws.url.includes('endpointing=250'));
    assert.deepEqual(ws.protocols, ['token', 'test-key']);
    assert.ok(ws.sent.some((item) => Buffer.isBuffer(item)));
    assert.ok(ws.sent.some((item) => typeof item === 'string' && item.includes('Finalize')));
    assert.ok(ws.sent.some((item) => typeof item === 'string' && item.includes('CloseStream')));
    assert.deepEqual(transcripts, ['hello vox']);
  } finally {
    if (originalKey === undefined) delete process.env.DEEPGRAM_API_KEY;
    else process.env.DEEPGRAM_API_KEY = originalKey;
    Object.defineProperty(globalThis, 'WebSocket', {
      value: originalWebSocket,
      configurable: true,
    });
  }
});
