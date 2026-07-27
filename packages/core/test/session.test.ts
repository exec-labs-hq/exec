/**
 * Session-level integration tests: the bus → TraceLogger faithful-record
 * pipeline (replay), and the spoken permission gate riding the dialogue
 * loop — the prompt must finish playing through the engine before the
 * session enters `awaiting` (PLAN Phase 2.5 + Phase 6).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { defaultConfig, voiceConfig } from '../src/config.js';
import {
  makeEvent,
  SeqCounter,
  assistantText,
  toolCall,
  toolResult,
  type CanonicalEvent,
} from '../src/core/events.js';
import { TraceLogger } from '../src/core/traceLogger.js';
import { runReplay } from '../src/core/replayRunner.js';
import { VoxSession, type SessionHooks } from '../src/core/voxSession.js';
import { DialogueController, type DialogueEngine } from '../src/voice/dialogue.js';
import type { EngineEvent, EngineInfo } from '../src/audio/engineClient.js';
import type { PlayFormat } from '../src/protocol/engine.js';
import type { STTConnector, Transcript } from '../src/voice/stt/STTConnector.js';
import type { TTSConnector } from '../src/voice/tts/TTSConnector.js';

// --- replay → one faithful record ---------------------------------------------

function events(sid: string): CanonicalEvent[] {
  const seq = new SeqCounter();
  const ev = (type: any, payload: any, phase: any = 'confirmed'): CanonicalEvent =>
    makeEvent({ type, payload, sessionId: sid, turnId: 1, seq: seq.next(), brain: 't', phase });
  return [
    ev('turn_start', {}),
    ev('tool_call', toolCall('bash', { command: 'pytest' }, 't1'), 'intent'),
    ev('tool_result', toolResult('t1', true, '3 failed')),
    ev('assistant_text', assistantText('Found the bug.')),
    ev('turn_end', {}),
  ];
}

test('bus subscribers write one faithful record', async () => {
  const sid = 'sess';
  const dir = mkdtempSync(join(tmpdir(), 'exec-'));
  const trace = join(dir, 'out.jsonl');
  const cfg = defaultConfig();
  cfg.narrator = 'template';
  cfg.tracePath = trace;
  const logger = new TraceLogger(trace, {
    sessionId: sid,
    brain: 't',
    voiceConfig: voiceConfig(cfg),
  });

  const captured: unknown[] = [];
  await runReplay(cfg, logger, events(sid), 'fix the test', 0, {
    onNarration: (nt) => {
      captured.push(nt);
    },
  });

  const recs = TraceLogger.read(trace);
  assert.equal(recs.length, 1);
  const r = recs[0];
  assert.equal(r.userUtterance, 'fix the test');
  assert.equal(r.agentEvents.length, 5);
  assert.ok(r.narrationTurns.length > 0);
  assert.ok(r.narrationTurns.every((nt) => nt.divergence === 0.0));
  assert.ok(captured.length > 0);
});

// --- spoken permission gate through the dialogue loop -----------------------------

/** Minimal DialogueEngine: records plays; a play resolves via finishPlay. */
class MiniEngine implements DialogueEngine {
  available = true;
  readonly plays: Array<{ id: number; format: PlayFormat; resolve: () => void }> = [];

  async start(): Promise<EngineInfo> {
    return { aec: 'webrtc' };
  }
  async stop(): Promise<void> {}
  flush(): void {}
  onFrame(_cb: (pcm: Buffer) => void): void {}
  onEvent(_cb: (ev: EngineEvent) => void): void {}

  async play(id: number, chunks: AsyncIterable<Buffer>, format: PlayFormat): Promise<void> {
    let release!: () => void;
    const done = new Promise<void>((resolve) => (release = resolve));
    this.plays.push({ id, format, resolve: release });
    for await (const _c of chunks) {
      /* consume the TTS stream like the real engine */
    }
    return done;
  }

  /** Engine reports the utterance's last sample reached the speakers. */
  finishPlay(id: number): void {
    this.plays.find((p) => p.id === id)?.resolve();
  }
}

/** STT that yields nothing — no capture ever opens in the permission test. */
function idleSTT(): STTConnector {
  return {
    async *transcribeStream(): AsyncIterator<Transcript> {},
  };
}

function oneChunkTTS(): TTSConnector {
  return {
    async *synthesizeStream(text: AsyncIterator<string>): AsyncIterator<Buffer> {
      let r = await text.next();
      while (!r.done) r = await text.next();
      yield Buffer.from([1, 2, 3]);
    },
    async cancel(): Promise<void> {},
  };
}

/** The kernel-facing confirm seam, reached past `private` for testing only
 * (tsx runs untyped; `private` is compile-time). */
type ConfirmSeam = {
  handleConfirm(req: {
    id: string;
    name: string;
    action: string;
    command: string;
  }): Promise<boolean>;
};

function makeSession(hooks: SessionHooks): VoxSession {
  const dir = mkdtempSync(join(tmpdir(), 'exec-session-'));
  const cfg = defaultConfig();
  cfg.narrator = 'template';
  const logger = new TraceLogger(join(dir, 'trace.jsonl'), {
    sessionId: 'test',
    brain: cfg.brain,
    voiceConfig: voiceConfig(cfg),
  });
  return new VoxSession(cfg, logger, hooks);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until(cond: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await sleep(5);
  }
}

test('permission prompt speaks through the dialogue loop before awaiting', async () => {
  const engine = new MiniEngine();
  const voice = new DialogueController(engine, idleSTT(), oneChunkTTS());
  const session = makeSession({
    onNarration: (nt, opts) => voice.speak(nt, opts),
    onPermissionPrompt: (a, c) => voice.speakPermission(a, c),
  });
  voice.orch = session;
  await voice.start();

  const confirm = (session as unknown as ConfirmSeam).handleConfirm({
    id: 't1',
    name: 'bash',
    action: 'bash',
    command: 'rm -rf ./tmp',
    risk: 'irreversible',
  });

  // The spoken prompt reaches the engine first…
  await until(() => engine.plays.length === 1);
  // …and the session must NOT be awaiting a keypress while it is still audible.
  assert.notEqual(session.snapshot().state, 'awaiting');

  engine.finishPlay(engine.plays[0].id); // engine acks: prompt fully played
  await until(() => session.snapshot().state === 'awaiting');
  assert.deepEqual(session.snapshot().permission, {
    action: 'bash',
    command: 'rm -rf ./tmp',
    toolCallId: 't1',
    risk: 'irreversible',
  });

  session.respondPermission(true);
  assert.equal(await confirm, true);
  assert.equal(session.snapshot().permission, null);
});
