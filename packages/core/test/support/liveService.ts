/**
 * Helpers for the opt-in smoke tests that talk to the real GPT-Live service.
 *
 * They rebuild what the Exec relay adds to the start frame (the delegate model and tool policy),
 * since the relay is not in this path, and speak test phrases with real synthesized speech.
 * Run only with EXEC_LIVE_SMOKE=1 and OPENAI_API_KEY, because they spend voice billing.
 */
import assert from 'node:assert/strict';
import { DEFAULT_VOICE } from '../../src/voice/characters.js';
import { liveInstructions } from '../../src/voice/live/instructions.js';
import { LIVE_SERVICE_URL, LiveSession } from '../../src/voice/live/LiveSession.js';
import { LIVE_BYTES_PER_MS } from '../../src/voice/live/protocol.js';
import type { LiveHandlers } from '../../src/voice/live/sessionTypes.js';
import { LIVE_TOOLS } from '../../src/voice/live/tools.js';
import { wsSocketFactory, type RealtimeSocketFactory } from '../../src/voice/realtime/socket.js';

export const liveKey = process.env.OPENAI_API_KEY ?? '';
export const liveSkip = process.env.EXEC_LIVE_SMOKE === '1' && liveKey !== ''
  ? false : 'set EXEC_LIVE_SMOKE=1 and OPENAI_API_KEY to run against the real service';

const CHUNK = 100 * LIVE_BYTES_PER_MS;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const withDelegateModel: RealtimeSocketFactory = (url, headers) => {
  const socket = wsSocketFactory(url, headers);
  const send = socket.send.bind(socket);
  socket.send = (data: string) => {
    const frame = JSON.parse(data) as { type: string; session?: { delegation: { responses: Record<string, unknown> } } };
    if (frame.type === 'session.start' && frame.session) {
      Object.assign(frame.session.delegation.responses, { model: process.env.EXEC_LIVE_DELEGATE_MODEL ?? 'gpt-5.1', tool_choice: 'auto' });
    }
    send(JSON.stringify(frame));
  };
  return socket;
};

/** The phrase as PCM16 speech, trimmed to whole samples because the service refuses a half one. */
export async function speak(text: string): Promise<Buffer> {
  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${liveKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'marin', input: text, response_format: 'pcm' }),
  });
  assert.ok(response.ok, `speech synthesis failed with ${response.status}`);
  const pcm = Buffer.from(await response.arrayBuffer());
  return pcm.subarray(0, pcm.length - (pcm.length % 2));
}

/** A live call with the production instructions and functions. */
export async function openLiveCall(handlers: LiveHandlers): Promise<LiveSession> {
  const session = new LiveSession({
    url: LIVE_SERVICE_URL, model: 'gpt-live-1',
    instructions: liveInstructions(DEFAULT_VOICE),
    voice: 'cedar', tools: LIVE_TOOLS, socketFactory: withDelegateModel, authorization: async () => liveKey,
  });
  await session.connect(handlers);
  return session;
}

/** Plays `pcm` in real time, then `silenceMs` of silence so the voice can answer. */
export async function play(session: LiveSession, pcm: Buffer, silenceMs: number): Promise<void> {
  for (let i = 0; i < pcm.length; i += CHUNK) {
    session.sendAudio(pcm.subarray(i, i + CHUNK));
    await sleep(100);
  }
  for (let i = 0; i < silenceMs / 100; i += 1) {
    session.sendAudio(Buffer.alloc(CHUNK));
    await sleep(100);
  }
}
