/**
 * DialogueController tests — drive the always-listening dialogue loop
 * (PLAN Phase 6) against a FakeEngineClient: an in-test event emitter that
 * implements the DialogueEngine surface, so no execd binary, audio hardware,
 * or network is needed. Covers both input policies (push-to-talk and
 * handsfree), keypress + sustained-audio barge-in, the played-ack speaking
 * path, and keyboard-only degradation.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DialogueController, type DialogueEngine } from '../src/voice/dialogue.js';
import {
  EngineFlushedError,
  type EngineEvent,
  type EngineInfo,
} from '../src/audio/engineClient.js';
import { FRAME_BYTES, type PlayFormat } from '../src/protocol/engine.js';
import type { STTConnector, Transcript } from '../src/voice/stt/STTConnector.js';
import type { TTSConnector } from '../src/voice/tts/TTSConnector.js';

// --- fakes ---------------------------------------------------------------

interface PlayRecord {
  id: number;
  format: PlayFormat;
  chunks: Buffer[];
  settled: boolean;
  resolve: () => void;
  reject: (err: Error) => void;
}

/** In-test engine: same surface as EngineClient, driven by emit* helpers. */
class FakeEngineClient implements DialogueEngine {
  available = true;
  started = false;
  stopCalls = 0;
  flushes = 0;
  readonly plays: PlayRecord[] = [];
  private frameCbs: Array<(pcm: Buffer) => void> = [];
  private eventCbs: Array<(ev: EngineEvent) => void> = [];

  async start(): Promise<EngineInfo> {
    this.started = true;
    return { aec: 'webrtc' };
  }

  async stop(): Promise<void> {
    this.stopCalls += 1;
  }

  onFrame(cb: (pcm: Buffer) => void): void {
    this.frameCbs.push(cb);
  }

  onEvent(cb: (ev: EngineEvent) => void): void {
    this.eventCbs.push(cb);
  }

  flush(): void {
    this.flushes += 1;
    for (const p of this.plays) {
      if (!p.settled) p.reject(new EngineFlushedError(p.id));
    }
  }

  async play(id: number, chunks: AsyncIterable<Buffer>, format: PlayFormat): Promise<void> {
    const rec: PlayRecord = {
      id,
      format,
      chunks: [],
      settled: false,
      resolve: () => {},
      reject: () => {},
    };
    const done = new Promise<void>((resolve, reject) => {
      rec.resolve = () => {
        if (!rec.settled) {
          rec.settled = true;
          resolve();
        }
      };
      rec.reject = (err) => {
        if (!rec.settled) {
          rec.settled = true;
          reject(err);
        }
      };
    });
    done.catch(() => {}); // flush may reject while chunks are still streaming
    this.plays.push(rec);
    for await (const c of chunks) {
      if (rec.settled) break;
      rec.chunks.push(c);
    }
    return done;
  }

  /** Deliver one 20 ms mic frame, exactly like execd's frame messages. */
  emitFrame(pcm: Buffer): void {
    for (const cb of this.frameCbs) cb(pcm);
  }

  /** Deliver one perception event (speech_start / speech_end / turn_end). */
  emitEvent(kind: EngineEvent['kind'], confidence?: number, echo?: EngineEvent['echo']): void {
    for (const cb of this.eventCbs) cb({ kind, confidence, echo });
  }

  /** Engine reports the utterance's last sample reached the speakers. */
  finishPlay(id: number): void {
    this.plays.find((p) => p.id === id)?.resolve();
  }
}

/** DialogueSession fake: records states/partials/interrupts, runs turns. */
function fakeOrch(opts: { onRunTurn?: (text: string) => Promise<void> | void } = {}) {
  const states: string[] = [];
  return {
    busy: false,
    interrupts: 0,
    partials: [] as string[],
    ttfaReports: [] as number[],
    states,
    state: 'idle' as string,
    noteTtsTtfa(ms: number) {
      this.ttfaReports.push(ms);
    },
    setState(next: string) {
      this.state = next;
      states.push(next);
    },
    setPartial(p: string) {
      this.partials.push(p);
    },
    setError(message: string) {
      this.state = 'error';
      states.push('error');
      throw new Error(message); // unexpected voice errors fail the test loudly
    },
    async runTurn(text: string) {
      this.busy = true;
      try {
        await opts.onRunTurn?.(text);
      } finally {
        this.busy = false;
      }
    },
    async handleLiveUtterance(text: string) {
      await this.runTurn(text);
    },
    async interrupt() {
      this.interrupts += 1;
      this.busy = false;
      this.state = 'idle';
      states.push('idle');
    },
    snapshot() {
      return { state: this.state as any };
    },
  };
}

function fakeSTT(finalText: string, onBytes?: (n: number) => void): STTConnector {
  return {
    async *transcribeStream(pcm: AsyncIterator<Buffer>): AsyncIterator<Transcript> {
      let bytes = 0;
      let r = await pcm.next();
      while (!r.done) {
        bytes += r.value.length;
        r = await pcm.next();
      }
      onBytes?.(bytes);
      if (finalText) yield { text: finalText, isFinal: true, confidence: 1 };
    },
  };
}

function silentTTS(): TTSConnector {
  return {
    async *synthesizeStream(): AsyncIterator<Buffer> {},
    async cancel(): Promise<void> {},
  };
}

/** TTS that drains the text and then yields the given audio chunks. */
function chunkTTS(...chunks: Buffer[]): TTSConnector {
  return {
    async *synthesizeStream(text: AsyncIterator<string>): AsyncIterator<Buffer> {
      let r = await text.next();
      while (!r.done) r = await text.next();
      for (const c of chunks) yield c;
    },
    async cancel(): Promise<void> {},
  };
}

function frame(fill: number): Buffer {
  const buf = Buffer.alloc(FRAME_BYTES);
  buf.fill(fill & 0xff);
  return buf;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until(cond: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await sleep(5);
  }
}

// --- push-to-talk policy ------------------------------------------------------

test('releaseVoice discards capture without finalizing or interrupting the session', async () => {
  const engine = new FakeEngineClient();
  let ran = '';
  const voice = new DialogueController(engine, fakeSTT('must not send'), silentTTS());
  const orch = fakeOrch({ onRunTurn: (text) => void (ran = text) });
  voice.claimVoice('a', orch);
  await voice.start();

  voice.startPushToTalk();
  engine.emitFrame(frame(4));
  voice.releaseVoice();
  voice.stopPushToTalk();
  await sleep(20);

  assert.equal(voice.isListening, false);
  assert.equal(voice.lockEnabled, false);
  assert.equal(ran, '');
  assert.equal(orch.interrupts, 0);
});

test('speakFor is silent after its tab releases voice', async () => {
  const engine = new FakeEngineClient();
  const voice = new DialogueController(engine, fakeSTT(''), chunkTTS(Buffer.from('audio')));
  voice.claimVoice('a', fakeOrch());
  await voice.start();
  voice.releaseVoice();

  await voice.speakFor('a', 'background answer');
  assert.equal(engine.plays.length, 0);
});

test('push-to-talk: tap opens capture, second tap finalizes and dispatches', async () => {
  const engine = new FakeEngineClient();
  let sttBytes = -1;
  let ran = '';
  const voice = new DialogueController(
    engine,
    fakeSTT('ptt turn', (n) => (sttBytes = n)),
    silentTTS(),
  );
  const orch = fakeOrch({ onRunTurn: (t) => void (ran = t) });
  voice.orch = orch;
  await voice.start();
  assert.equal(voice.micAvailable, true);

  engine.emitFrame(frame(1)); // pre-tap frame: flows (always listening), not captured
  voice.onTalkKey();
  assert.equal(voice.isListening, true);
  assert.equal(voice.state, 'capturing');
  assert.equal(orch.state, 'listening');

  engine.emitFrame(frame(2));
  engine.emitFrame(frame(3));
  voice.onTalkKey(); // finalize

  await until(() => ran === 'ptt turn');
  // exactly the two open-gate frames: a plain tap never seeds preroll
  assert.equal(sttBytes, 2 * FRAME_BYTES);
  await until(() => orch.state === 'idle');
  assert.equal(voice.isListening, false);
});

test('push-to-talk over silence discards the STT result and never dispatches a turn', async () => {
  const engine = new FakeEngineClient();
  let ran = '';
  const voice = new DialogueController(
    engine,
    fakeSTT('hallucinated silence text'),
    silentTTS(),
  );
  const orch = fakeOrch({ onRunTurn: (t) => void (ran = t) });
  voice.orch = orch;
  await voice.start();

  // A prior handsfree round already proves VAD is active this run.
  voice.startLock();
  engine.emitEvent('speech_start');
  engine.emitEvent('turn_end');
  voice.stopLock();

  // Now hold the hotkey over silence: no speech_start ever fires. The STT
  // call still runs (transcribeOnce is already in flight from open, and the
  // codebase has no provider-level cancellation — see Technical PRD), but
  // its (here: hallucinated) result must never reach runTurn.
  voice.onTalkKey();
  assert.equal(voice.isListening, true);
  engine.emitFrame(frame(0));
  engine.emitFrame(frame(0));
  voice.onTalkKey(); // finalize

  await sleep(30);
  assert.equal(ran, '', 'hallucinated STT text for a silent window was never dispatched');
  assert.equal(voice.isListening, false);
  assert.equal(orch.state, 'idle');
});

test('push-to-talk without any VAD activity this session still transcribes (fail open)', async () => {
  const engine = new FakeEngineClient();
  let ran = '';
  const voice = new DialogueController(
    engine,
    fakeSTT('no vad model loaded'),
    silentTTS(),
  );
  const orch = fakeOrch({ onRunTurn: (t) => void (ran = t) });
  voice.orch = orch;
  await voice.start();

  // No speech_start/speech_end/turn_end ever arrives this session (as if no
  // Silero model is loaded) — PTT must behave exactly as it always has.
  voice.onTalkKey();
  engine.emitFrame(frame(1));
  voice.onTalkKey();

  await until(() => ran === 'no vad model loaded');
});

// --- handsfree policy ---------------------------------------------------------

test('handsfree: speech_start opens capture with preroll, turn_end dispatches', async () => {
  const engine = new FakeEngineClient();
  let sttBytes = -1;
  let ran = '';
  const voice = new DialogueController(
    engine,
    fakeSTT('handsfree turn', (n) => (sttBytes = n)),
    silentTTS(),
    { prerollMs: 500 },
  );
  const orch = fakeOrch({ onRunTurn: (t) => void (ran = t) });
  voice.orch = orch;
  await voice.start();

  voice.startLock();
  assert.equal(voice.lockEnabled, true);
  assert.equal(orch.state, 'locked');

  engine.emitFrame(frame(1)); // lands in the preroll ring before the detector fires
  engine.emitEvent('speech_start');
  assert.equal(voice.isListening, true);
  assert.equal(orch.state, 'listening');
  engine.emitFrame(frame(2));
  engine.emitFrame(frame(3));
  engine.emitEvent('turn_end');

  await until(() => ran === 'handsfree turn');
  // preroll frame + the two live frames all reached STT
  assert.equal(sttBytes, 3 * FRAME_BYTES);
  await until(() => orch.state === 'locked'); // handsfree stays enabled after the turn
});

test('handsfree unlock is instant and cancels the active capture', async () => {
  const engine = new FakeEngineClient();
  let ran = '';
  const voice = new DialogueController(engine, fakeSTT('should not run'), silentTTS());
  const orch = fakeOrch({ onRunTurn: (t) => void (ran = t) });
  voice.orch = orch;
  await voice.start();

  voice.startLock();
  engine.emitEvent('speech_start'); // capture opens
  assert.equal(voice.isListening, true);
  voice.stopLock();
  assert.equal(voice.lockEnabled, false);
  assert.equal(voice.isListening, false);
  await sleep(20); // give the orphaned capture a chance to (wrongly) dispatch
  assert.equal(ran, '');
  assert.equal(orch.state, 'idle');
});

test('handsfree turn_end with a mostly-silent capture discards the result instead of dispatching', async () => {
  const engine = new FakeEngineClient();
  let ran = '';
  const voice = new DialogueController(
    engine,
    fakeSTT('hallucinated noise text'),
    silentTTS(),
    { handsfreeVoicedRatioFloor: 0.5 },
  );
  const orch = fakeOrch({ onRunTurn: (t) => void (ran = t) });
  voice.orch = orch;
  await voice.start();
  voice.startLock();

  engine.emitEvent('speech_start'); // opens capture; clock starts as "voiced"
  engine.emitEvent('speech_end'); // ends the (brief) voiced span almost immediately
  await sleep(60); // most of the window elapses as silence before turn_end
  engine.emitEvent('turn_end');

  await until(() => !voice.isListening);
  assert.equal(ran, '', 'a mostly-silent capture never dispatches a turn');
  assert.equal(voice.isListening, false);
  assert.equal(orch.state, 'locked', 'settles straight back to locked, not thinking');
});

test('handsfree turn_end with sustained speech dispatches normally', async () => {
  const engine = new FakeEngineClient();
  let ran = '';
  const voice = new DialogueController(
    engine,
    fakeSTT('real utterance'),
    silentTTS(),
    { handsfreeVoicedRatioFloor: 0.5 },
  );
  const orch = fakeOrch({ onRunTurn: (t) => void (ran = t) });
  voice.orch = orch;
  await voice.start();
  voice.startLock();

  engine.emitEvent('speech_start'); // stays "voiced" all the way to turn_end
  engine.emitFrame(frame(5));
  engine.emitEvent('turn_end');

  await until(() => ran === 'real utterance');
});

// --- barge-in -----------------------------------------------------------------

test('keypress barge-in while speaking flushes engine, interrupts, opens capture', async () => {
  const engine = new FakeEngineClient();
  const voice = new DialogueController(engine, fakeSTT(''), chunkTTS(Buffer.from([1, 2])));
  const orch = fakeOrch();
  voice.orch = orch;
  await voice.start();

  const speaking = voice.speak('a long narration line');
  await until(() => engine.plays.length === 1 && engine.plays[0].chunks.length === 1);
  assert.equal(voice.state, 'speaking');

  voice.bargeIn();
  await speaking; // resolves quietly: a flush is an intentional interruption
  assert.ok(engine.flushes >= 1, 'engine flushed');
  assert.equal(orch.interrupts, 1, 'session interrupted');
  assert.equal(voice.isListening, true, 'capture opened for the follow-up');
  assert.equal(orch.state, 'listening');
});

test('handsfree audio barge-in: sustained speech interrupts non-audible work, a blip does not', async () => {
  const engine = new FakeEngineClient();
  const voice = new DialogueController(engine, fakeSTT(''), silentTTS(), {
    bargeInSustainMs: 20,
  });
  const orch = fakeOrch();
  voice.orch = orch;
  await voice.start();
  voice.startLock();
  orch.busy = true;

  // blip: speech_end lands inside the sustain window → not a barge-in
  engine.emitEvent('speech_start');
  engine.emitEvent('speech_end');
  await sleep(50);
  assert.equal(orch.interrupts, 0);
  assert.equal(voice.isListening, false);

  // sustained speech: no speech_end within the window → barge-in fires
  engine.emitEvent('speech_start');
  await sleep(50);
  assert.equal(orch.interrupts, 1);
  assert.equal(voice.isListening, true);
});

test('handsfree rejects playback speech_start without native echo metrics', async () => {
  const engine = new FakeEngineClient();
  let sttBytes = -1;
  const voice = new DialogueController(
    engine,
    fakeSTT('after playback', (n) => (sttBytes = n)),
    chunkTTS(Buffer.from([9])),
    { playbackBargeInSustainMs: 20, playbackBargeInMinRms: 0.03 },
  );
  const orch = fakeOrch();
  voice.orch = orch;
  await voice.start();
  voice.startLock();

  const speaking = voice.speak('narration in progress');
  await until(() => engine.plays.length === 1);
  engine.emitFrame(frame(1)); // playback-era mic audio must not seed normal preroll

  engine.emitEvent('speech_start');
  await sleep(50);
  assert.equal(orch.interrupts, 0);
  assert.equal(voice.isListening, false);
  assert.equal(engine.flushes, 0);

  engine.finishPlay(engine.plays[0].id);
  await speaking;

  engine.emitEvent('speech_start');
  assert.equal(voice.isListening, true);
  engine.emitFrame(frame(2));
  engine.emitEvent('turn_end');

  await until(() => sttBytes !== -1);
  assert.equal(sttBytes, FRAME_BYTES, 'playback-era echo frame was not replayed into STT');
});

test('handsfree rejects native-correlated playback echo during playback', async () => {
  const engine = new FakeEngineClient();
  const voice = new DialogueController(engine, fakeSTT(''), chunkTTS(Buffer.from([7])), {
    playbackBargeInSustainMs: 20,
    playbackBargeInMinRms: 0.03,
    playbackBargeInMaxEchoCorrelation: 0.65,
  });
  const orch = fakeOrch();
  voice.orch = orch;
  await voice.start();
  voice.startLock();

  const speaking = voice.speak('narration in progress');
  await until(() => engine.plays.length === 1);

  engine.emitEvent('speech_start', undefined, {
    mic_rms: 0.12,
    far_rms: 0.1,
    aec_rms: 0.032,
    echo_correlation: 0.95,
  });
  engine.emitFrame(frame(4)); // would pass the RMS floor without native correlation
  await sleep(50);

  assert.equal(orch.interrupts, 0);
  assert.equal(voice.isListening, false);
  assert.equal(engine.flushes, 0);

  engine.emitEvent('speech_end');
  engine.finishPlay(engine.plays[0].id);
  await speaking;
});

test('handsfree accepts strong sustained user speech over playback', async () => {
  const engine = new FakeEngineClient();
  let sttBytes = -1;
  const voice = new DialogueController(
    engine,
    fakeSTT('interrupting user', (n) => (sttBytes = n)),
    chunkTTS(Buffer.from([8])),
    { playbackBargeInSustainMs: 20, playbackBargeInMinRms: 0.03 },
  );
  const orch = fakeOrch();
  voice.orch = orch;
  await voice.start();
  voice.startLock();

  const speaking = voice.speak('narration in progress');
  await until(() => engine.plays.length === 1);

  engine.emitEvent('speech_start', undefined, {
    mic_rms: 0.25,
    far_rms: 0.04,
    aec_rms: 0.18,
    echo_correlation: 0.2,
  });
  engine.emitFrame(frame(60)); // strong cleaned mic signal: likely near-field user speech
  await sleep(50);

  await speaking;
  assert.equal(orch.interrupts, 1);
  assert.equal(engine.flushes, 1);
  assert.equal(voice.isListening, true);
  assert.equal(orch.state, 'listening');

  engine.emitFrame(frame(61));
  engine.emitEvent('turn_end');
  await until(() => sttBytes !== -1);
  assert.equal(sttBytes, 2 * FRAME_BYTES, 'candidate frame seeded the interrupted turn');
});

// --- speaking path -------------------------------------------------------------

test('speak resolves on played ack and passes the configured play format', async () => {
  const engine = new FakeEngineClient();
  const voice = new DialogueController(engine, fakeSTT(''), chunkTTS(Buffer.from([7])), {
    playFormat: 'pcm16k',
  });
  voice.orch = fakeOrch();
  await voice.start();

  const speaking = voice.speak('hello');
  await until(() => engine.plays.length === 1 && engine.plays[0].chunks.length === 1);
  assert.equal(engine.plays[0].format, 'pcm16k');

  let resolved = false;
  void speaking.then(() => (resolved = true));
  await sleep(20);
  assert.equal(resolved, false, 'speak waits for the engine played ack');
  engine.finishPlay(engine.plays[0].id);
  await speaking;
});

test('speak reports time-to-first-audio once the first TTS byte lands', async () => {
  const engine = new FakeEngineClient();
  const voice = new DialogueController(engine, fakeSTT(''), chunkTTS(Buffer.from([5])));
  const orch = fakeOrch();
  voice.orch = orch;
  await voice.start();

  const speaking = voice.speak('measured line');
  await until(() => engine.plays.length === 1);
  // reported as soon as synthesis produced audio — before playback finished
  assert.equal(orch.ttfaReports.length, 1);
  assert.ok(orch.ttfaReports[0] >= 0);
  engine.finishPlay(engine.plays[0].id);
  await speaking;

  // a silent TTS (no key) never reports: nothing became audible
  const silent = new DialogueController(new FakeEngineClient(), fakeSTT(''), silentTTS());
  const silentSession = fakeOrch();
  silent.orch = silentSession;
  await silent.start();
  await silent.speak('never synthesized');
  assert.equal(silentSession.ttfaReports.length, 0);
});

test('speak abort (scheduler preemption) flushes the engine and resolves', async () => {
  const engine = new FakeEngineClient();
  const voice = new DialogueController(engine, fakeSTT(''), chunkTTS(Buffer.from([1])));
  voice.orch = fakeOrch();
  await voice.start();

  const ctrl = new AbortController();
  const speaking = voice.speak('preempted line', { signal: ctrl.signal });
  await until(() => engine.plays.length === 1);
  ctrl.abort();
  await speaking;
  assert.ok(engine.flushes >= 1);
});

// --- degraded mode -------------------------------------------------------------

test('missing engine degrades to keyboard-only: start never throws, speak is silent', async () => {
  const engine = new FakeEngineClient();
  engine.available = false;
  const voice = new DialogueController(engine, fakeSTT(''), chunkTTS(Buffer.from([1])));
  voice.orch = fakeOrch();
  await voice.start();

  assert.equal(voice.micAvailable, false);
  assert.match(voice.audioError ?? '', /make engine/);
  await voice.speak('hello'); // no engine: resolves without playing anything
  assert.equal(engine.plays.length, 0);
});
