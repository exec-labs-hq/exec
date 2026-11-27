import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { VOICE_INPUT_PROTOCOL_VERSION } from '../src/voice-input/protocol.js';

const directory = mkdtempSync(join(tmpdir(), 'exec-voice-metrics-'));
process.env.EXEC_METRICS_DIR = directory;
delete process.env.DO_NOT_TRACK;
delete process.env.EXEC_METRICS;

// Dynamic imports: EXEC_METRICS_DIR must be set before voiceMetrics initializes process metrics.
const { flushVoiceMetrics, recordVoiceFailure } = await import('../src/voice-input/voiceMetrics.js');
const { classifyDictationFailure, VOICE_MIC_UNAVAILABLE } = await import('../src/voice-input/failureState.js');

after(() => rmSync(directory, { recursive: true, force: true }));

test('a voice failure is counted by cause, from what the person was shown', () => {
  recordVoiceFailure(classifyDictationFailure(new Error('getaddrinfo ENOTFOUND api.example.com')));
  recordVoiceFailure(classifyDictationFailure(new Error('timed out')));
  recordVoiceFailure(classifyDictationFailure(new Error('timed out')));
  recordVoiceFailure(classifyDictationFailure(new Error('something nobody planned for')));
  recordVoiceFailure(VOICE_MIC_UNAVAILABLE);
  recordVoiceFailure('a sentence no classifier produced');
  flushVoiceMetrics();

  const spool = join(directory, 'spool');
  const counts = new Map<string, number>();
  for (const file of readdirSync(spool)) {
    for (const sample of JSON.parse(readFileSync(join(spool, file), 'utf8')).samples) {
      counts.set(sample.l.reason, (counts.get(sample.l.reason) ?? 0) + sample.v);
    }
  }
  assert.deepEqual(Object.fromEntries(counts), { offline: 1, timeout: 2, unavailable: 2, other: 1 });
});

test('binding a conversation while the audio engine is unavailable records an unavailable voice failure', async () => {
  const childDir = mkdtempSync(join(tmpdir(), 'exec-voice-host-metrics-'));
  try {
    const mainPath = join(import.meta.dirname, '../src/voice-input/main.ts');
    const child = spawn(process.execPath, ['--import', 'tsx', mainPath], {
      env: {
        ...process.env,
        EXEC_METRICS_DIR: childDir,
        EXEC_ENGINE_PATH: join(childDir, 'missing-exec-audiod'),
      },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const exited = once(child, 'exit');
    child.stdin.write(`${JSON.stringify({ t: 'hello', v: VOICE_INPUT_PROTOCOL_VERSION })}\n`);
    let sawErrorSnapshot = false;
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      const msg = JSON.parse(line);
      if (msg.t === 'ready') {
        assert.equal(msg.engine_ok, false);
        child.stdin.write('{"t":"bind_conversation","conversation_id":"conv-1","spoken_replies":false}\n');
      } else if (msg.t === 'voice_snapshot' && msg.state === 'error') {
        assert.equal(msg.error, 'Microphone input is unavailable.');
        sawErrorSnapshot = true;
        child.stdin.write('{"t":"shutdown"}\n');
        child.stdin.end();
        break;
      }
    }
    assert.equal(sawErrorSnapshot, true);
    const [code] = await exited;
    assert.equal(code, 0);
    const spool = join(childDir, 'spool');
    assert.equal(existsSync(spool), true, 'expected flushed spool directory from voice-input host');
    const samples = readdirSync(spool).flatMap((f) => JSON.parse(readFileSync(join(spool, f), 'utf8')).samples);
    assert.deepEqual(samples, [{ n: 'exec_voice_failures_total', l: { reason: 'unavailable' }, v: 1 }]);
  } finally {
    rmSync(childDir, { recursive: true, force: true });
  }
});
