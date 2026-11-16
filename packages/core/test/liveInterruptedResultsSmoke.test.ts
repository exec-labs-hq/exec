/**
 * Three questions asked in quick succession, each interrupting the voice while the last one's result
 * is still on its way, against the real Gemini service (feature: exec-live).
 *
 * Checks that the provider generates each result's opening marker once. Output transcripts can
 * arrive before PCM, including while local playback suppresses audio, so this does not prove what
 * the person heard. Deterministic relay tests cover interruption before the first PCM separately.
 * Skipped unless EXEC_LIVE_SMOKE=1,
 * EXEC_LIVE_URL names a running relay, and macOS `say` can synthesise the questions. See
 * liveInputSmoke.test.ts for how to serve the relay locally.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LiveVoiceInput } from '../src/voice/live/LiveVoiceInput.js';
import type { BackendTask } from '../src/voice/live/LiveCall.js';
import { LIVE_BYTES_PER_MS } from '../src/voice/live/protocol.js';
import { FakeEngine, tick } from './support/liveHarness.js';

const relayUrl = process.env.EXEC_LIVE_URL;
const skip = process.env.EXEC_LIVE_SMOKE === '1' && relayUrl && process.platform === 'darwin'
  ? false
  : 'set EXEC_LIVE_SMOKE=1 and EXEC_LIVE_URL (a running relay) on macOS to run against the real service';

const QUESTIONS = [
  'What is the latest model released by Moonshot AI?',
  'The latest model released by Anthropic.',
  'What is the heaviest metal in the periodic table?',
];
/** What each worker reports, with the opening words that only that result has. */
const RESULTS = [
  { text: "Moonshot AI's newest model is Kimi K3.1 Pro, a roughly 3-trillion-parameter model with a 1-million-token context window.", marker: /moonshot ai'?s newest model/i },
  { text: "Anthropic's newest models are Claude Fable 5.2 and Claude Mythos 5.2, released November 9, 2026.", marker: /anthropic'?s newest models/i },
  { text: 'The heaviest metal is osmium, the densest naturally occurring element, at about 22.59 grams per cubic centimetre.', marker: /heaviest metal is/i },
];

/** The question as 24 kHz mono 16-bit PCM, the microphone's own format. */
function synthesise(dir: string, index: number): Buffer {
  const aiff = join(dir, `q${index}.aiff`);
  const wav = join(dir, `q${index}.wav`);
  execFileSync('say', ['-v', 'Samantha', '-o', aiff, QUESTIONS[index]!]);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@24000', '-c', '1', aiff, wav]);
  const bytes = readFileSync(wav);
  return bytes.subarray(bytes.indexOf('data') + 8);
}

/** `workMs` is how long each worker takes; `gapMs` is how soon after a result the next question starts. */
for (const { name, workMs, gapMs } of [
  { name: 'results arrive while the voice is still acknowledging, and the next question follows at once', workMs: 2_500, gapMs: 500 },
  { name: 'results arrive after the voice has gone quiet, and the next question follows soon after', workMs: 8_000, gapMs: 1_800 },
]) {
  test(`every result marker is generated exactly once: ${name}`, { skip, timeout: 240_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exec-interrupted-'));
    const engine = new FakeEngine();
    const requests: BackendTask[] = [];
    const said: string[] = [];
    const input = new LiveVoiceInput({
      substrate: engine,
      url: relayUrl as string,
      authorization: async () => process.env.EXEC_LIVE_TOKEN ?? 'dev',
      voice: null,
      newId: () => 'interrupted_results',
      onSessionStarted: () => undefined,
      onSessionEnded: () => undefined,
      onRequest: (task) => requests.push(task),
      onSpeaking: () => undefined,
      onTranscript: (role, text) => { if (role === 'assistant') said.push(text); },
      onUnavailable: () => assert.fail('the call must connect'),
    });
    try {
      input.start();
      await tick(3_000);
      for (const [index, result] of RESULTS.entries()) {
        const pcm = synthesise(dir, index);
        input.micOpened();
        for (let at = 0; at < pcm.length; at += 100 * LIVE_BYTES_PER_MS) {
          engine.mic(pcm.subarray(at, at + 100 * LIVE_BYTES_PER_MS));
          await tick(100);
        }
        input.micClosed();
        while (requests.length <= index) await tick(100);
        await tick(workMs);
        input.update(requests[index]!.id, 'done', result.text);
        await tick(gapMs);
      }
      // Queued results are said one per turn, so the last can come well after the first.
      const deadline = Date.now() + 100_000;
      while (Date.now() < deadline && !RESULTS.every(({ marker }) => marker.test(said.join(''))) ) await tick(500);
      await tick(10_000);
      const spoken = said.join('');
      for (const { marker } of RESULTS) {
        const count = spoken.match(new RegExp(marker.source, 'gi'))?.length ?? 0;
        assert.equal(count, 1, `${marker} was said ${count} times, not once: ${spoken}`);
      }
    } finally {
      await input.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
