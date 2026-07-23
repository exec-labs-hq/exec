import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEnv, defaultConfig } from '../src/config.js';
import { HostedInferenceClient } from '../src/inference/client.js';
import { HostedSTT, HostedTTS } from '../src/inference/hostedVoice.js';
import { createSTTConnector, createTTSConnector, createVoiceStack } from '../src/voice/factory.js';

const client = new HostedInferenceClient({
  baseURL: 'http://127.0.0.1',
  tokens: {
    async require() {
      return { token: 'test' };
    },
  },
});

test('voice factory selects hosted connectors', () => {
  const cfg = defaultConfig();
  assert.ok(createSTTConnector(cfg, client) instanceof HostedSTT);
  assert.ok(createTTSConnector(cfg, client) instanceof HostedTTS);
  cfg.tts = 'elevenlabs';
  assert.ok(createTTSConnector(cfg, client) instanceof HostedTTS);
});

test('provider secrets do not alter hosted voice preferences', () => {
  const old = process.env.DEEPGRAM_API_KEY;
  process.env.DEEPGRAM_API_KEY = 'must-be-ignored';
  try {
    const cfg = defaultConfig();
    cfg.stt = 'openai-whisper';
    applyEnv(cfg);
    assert.equal(cfg.stt, 'openai-whisper');
  } finally {
    if (old === undefined) delete process.env.DEEPGRAM_API_KEY;
    else process.env.DEEPGRAM_API_KEY = old;
  }
});

test('hosted voice formats match server adapters', () => {
  const cfg = defaultConfig();
  assert.equal(createVoiceStack(cfg, client).playFormat, 'pcm16k');
  cfg.tts = 'elevenlabs';
  assert.equal(createVoiceStack(cfg, client).playFormat, 'mp3');
});
