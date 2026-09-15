/**
 * EngineClient - owns the exec-audiod child process (PLAN.md Phase 4).
 *
 * Spawns the Rust audio engine, performs the hello/ready handshake, and
 * exposes typed audio I/O to the rest of the core: echo-cancelled mic
 * frames come out, model audio goes in, `flush()` is barge-in. This is
 * the only process boundary between the TS core and real audio hardware.
 * Data flow: `exec-audiod stdout → WireFrameDecoder → onFrame/onEvent/play
 * resolution` and `play()/config()/flush() → encode → exec-audiod stdin`.
 *
 * Crash policy: after the first successful handshake, an unexpected exit
 * is surfaced via onError and the engine is respawned with capped backoff
 * (config is re-sent; in-flight plays reject). Failures before the first
 * ready - missing binary, bad version - are fatal: start() rejects and
 * nothing retries, because retrying a misconfiguration cannot help.
 */

import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { processDiagnostics, type ChildLifecycleRecorder } from '../diagnostics/recorder.js';
import {
  encodeControl,
  encodePlayChunk,
  decodeEngineMessage,
  WireFrameDecoder,
  PROTOCOL_VERSION,
  type AecKind,
  type EchoMetrics,
  type EngineConfigPatch,
  type EngineMetrics,
  type EngineToCoreControl,
  type PlayFormat,
} from '../protocol/engine.js';

// --- injectable process surface ---------------------------------------------

/**
 * The slice of a child process the client actually uses. `ChildProcess`
 * satisfies it structurally; tests inject a fake (no real binary needed).
 */
export interface EngineChildLike {
  /** Engine's stdin; protocol bytes are written here. */
  stdin: {
    write(data: Buffer): boolean;
    once?(event: 'drain', listener: () => void): void;
    removeListener?(event: 'drain', listener: () => void): void;
  } | null;
  /** Engine's stdout; protocol bytes arrive here. */
  stdout: { on(event: 'data', listener: (chunk: Buffer) => void): void } | null;
  /** Process lifecycle events ('exit' fires once when the engine dies). */
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void;
  /** Spawn-level failures (binary missing, EACCES…). */
  on(event: 'error', listener: (err: Error) => void): void;
  /** Force-terminate the engine. */
  kill(signal?: NodeJS.Signals): boolean;
  /** Present on real ChildProcess instances. Fixtures may omit it. */
  pid?: number;
}

/** Factory for the engine process — injected in tests, node spawn in prod. */
export type EngineSpawnFn = (command: string, args: readonly string[]) => EngineChildLike;

// --- options / results --------------------------------------------------------

/** Tunables; every field has a production default. */
export interface EngineClientOptions {
  /** Process factory override (tests). Default: node child_process.spawn. */
  spawnFn?: EngineSpawnFn;
  /** Skip binary resolution and run exactly this command (tests/tooling). */
  binaryPath?: string;
  /** Extra CLI arguments for the engine (e.g. `['--loopback']` lets doctor
   * check the binary without touching real audio devices). Default none. */
  args?: readonly string[];
  /** How long to wait for `ready` after spawning. Default 5000 ms. */
  handshakeTimeoutMs?: number;
  /** Backoff ladder between respawn attempts; last entry repeats. */
  respawnDelaysMs?: readonly number[];
  /** Grace between `shutdown` and SIGKILL in stop(). Default 1500 ms. */
  stopGraceMs?: number;
  /** Maximum wait for stdin drain progress. Default 2000 ms. */
  writeTimeoutMs?: number;
  /** Maximum wait for `played` after play_end. Default 30000 ms. */
  playedTimeoutMs?: number;
  /** Bound for data waiting behind stdin backpressure. Default 4 MiB. */
  maxPendingWriteBytes?: number;
  /** Maximum silence from a running engine before restart. Default 10000 ms. */
  engineIdleTimeoutMs?: number;
  /** Typed process-lifecycle sink, normally the configured process recorder. */
  diagnostics?: ChildLifecycleRecorder;
}

/** What a successful handshake tells us about the engine. */
export interface EngineInfo {
  /** Echo-cancellation backend the engine was built with. */
  aec: AecKind;
}

/** A perception event forwarded from the engine (Phase 5 emits these). */
export interface EngineEvent {
  /** speech_start | speech_end | turn_end. */
  kind: 'speech_start' | 'speech_end' | 'turn_end';
  /** Detector confidence 0..1 when provided. */
  confidence?: number;
  /** Native Rust acoustic metrics, present when live capture has a playback reference. */
  echo?: EchoMetrics;
}

/** The audio devices the engine opened. Sent once per engine process, right
 * after `ready` — so it arrives again after every crash respawn. */
export interface EngineDevices {
  /** Human-readable capture device name (the microphone). */
  input: string;
  /** Human-readable playback device name (the speakers). */
  output: string;
}

/**
 * Rejection type for plays killed by barge-in, so callers can tell an
 * intentional flush apart from a crash.
 */
export class EngineFlushedError extends Error {
  constructor(id: number) {
    super(`utterance ${id} flushed`);
    this.name = 'EngineFlushedError';
  }
}

export class EnginePlaybackTimeoutError extends Error {
  constructor(id: number) {
    super(`utterance ${id} playback acknowledgement timed out`);
    this.name = 'EnginePlaybackTimeoutError';
  }
}

const DEFAULT_RESPAWN_DELAYS_MS: readonly number[] = [250, 500, 1000, 2000, 5000];
const AUDIO_ENGINE_BINARY = 'exec-audiod';

// --- binary resolution ---------------------------------------------------------

/**
 * Locate the exec-audiod binary. Order: EXEC_ENGINE_PATH env var, the repo's
 * release build, the repo's debug build, then a PATH lookup — so a dev
 * checkout "just works" after `cargo build` and a packaged install can
 * ship the binary anywhere and point at it.
 */
function resolveBinary(explicit?: string): { command: string; available: boolean } {
  if (explicit !== undefined) {
    return { command: explicit, available: true }; // caller takes responsibility
  }
  const env = process.env.EXEC_ENGINE_PATH;
  if (env !== undefined && env.length > 0) {
    // An explicit env path is intent: never fall through past it.
    return { command: env, available: existsSync(env) };
  }
  // This file lives at packages/core/src/audio/ (or .../dist/audio/); `../..`
  // is the core package root. exec-audiod is a SIBLING package at ../engine in the
  // monorepo layout, so its binaries sit under ../engine/target (see
  // docs/ARCHITECTURE.md).
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const exe = process.platform === 'win32' ? `${AUDIO_ENGINE_BINARY}.exe` : AUDIO_ENGINE_BINARY;
  for (const rel of [
    join('..', 'engine', 'target', 'release', exe),
    join('..', 'engine', 'target', 'debug', exe),
  ]) {
    const candidate = join(root, rel);
    if (existsSync(candidate)) return { command: candidate, available: true };
  }
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir.length > 0 && existsSync(join(dir, exe))) {
      return { command: join(dir, exe), available: true };
    }
  }
  return { command: exe, available: false };
}

// --- client -----------------------------------------------------------------

type State = 'idle' | 'starting' | 'running' | 'down' | 'stopped';

interface PendingPlay {
  resolve: () => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout | null;
}

/**
 * Typed client for one exec-audiod process. One instance per session; create,
 * `start()`, then use `play`/`flush`/`onFrame` until `stop()`.
 */
export class EngineClient {
  /** True if an exec-audiod binary was found (or injected); start() fails otherwise. */
  readonly available: boolean;

  private readonly command: string;
  private readonly args: readonly string[];
  private readonly spawnFn: EngineSpawnFn;
  private readonly handshakeTimeoutMs: number;
  private readonly respawnDelaysMs: readonly number[];
  private readonly stopGraceMs: number;
  private readonly writeTimeoutMs: number;
  private readonly playedTimeoutMs: number;
  private readonly maxPendingWriteBytes: number;
  private readonly engineIdleTimeoutMs: number;
  private engineIdleTimer: NodeJS.Timeout | null = null;
  private pendingWriteBytes = 0;
  private writeTail: Promise<void> = Promise.resolve();

  private child: EngineChildLike | null = null;
  private decoder = new WireFrameDecoder();
  private state: State = 'idle';
  /** Set once a handshake succeeded — the gate for crash respawning. */
  private everReady = false;
  /** Set on unrecoverable failures (version mismatch): no respawns after. */
  private fatal = false;
  private respawnAttempt = 0;
  private respawnTimer: NodeJS.Timeout | null = null;
  private readyWaiter: {
    resolve: (info: EngineInfo) => void;
    reject: (err: Error) => void;
  } | null = null;
  private readonly pendingPlays = new Map<number, PendingPlay>();
  /** Accumulated config; re-sent after every (re)spawn so crashes are seamless. */
  private effectiveConfig: EngineConfigPatch = {};
  private readonly diagnostics: ChildLifecycleRecorder | undefined;
  private childGeneration = 0;
  private restartCount = 0;

  private readonly frameCbs: Array<(pcm: Buffer) => void> = [];
  private readonly eventCbs: Array<(ev: EngineEvent) => void> = [];
  private readonly errorCbs: Array<(err: Error) => void> = [];
  private readonly devicesCbs: Array<(d: EngineDevices) => void> = [];
  private readonly metricsCbs: Array<(m: EngineMetrics) => void> = [];
  private lastOutboundDrops = 0;
  private outboundDropStreak = 0;
  private outputDegraded = false;

  constructor(opts: EngineClientOptions = {}) {
    const resolved = resolveBinary(opts.binaryPath);
    this.command = resolved.command;
    this.args = opts.args ?? [];
    this.available = resolved.available;
    this.spawnFn =
      opts.spawnFn ??
      ((command, args) =>
        // stderr ignored: the CLI owns the terminal (Ink) and exec-audiod only
        // writes rare diagnostics there.
        nodeSpawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] }));
    this.handshakeTimeoutMs = opts.handshakeTimeoutMs ?? 5000;
    this.respawnDelaysMs = opts.respawnDelaysMs ?? DEFAULT_RESPAWN_DELAYS_MS;
    this.stopGraceMs = opts.stopGraceMs ?? 1500;
    this.writeTimeoutMs = opts.writeTimeoutMs ?? 2000;
    this.playedTimeoutMs = opts.playedTimeoutMs ?? 30_000;
    this.maxPendingWriteBytes = opts.maxPendingWriteBytes ?? 4 * 1024 * 1024;
    this.engineIdleTimeoutMs = opts.engineIdleTimeoutMs ?? 10_000;
    this.diagnostics = opts.diagnostics ?? processDiagnostics();
  }

  /** Mic frames: one 640-byte Buffer of echo-cancelled PCM every 20 ms. */
  onFrame(cb: (pcm: Buffer) => void): void {
    this.frameCbs.push(cb);
  }

  /** Perception events (speech_start/speech_end/turn_end — Phase 5). */
  onEvent(cb: (ev: EngineEvent) => void): void {
    this.eventCbs.push(cb);
  }

  /** Engine trouble: crashes, respawns, protocol errors. Advisory only —
   * the client already took the corrective action when this fires. */
  onError(cb: (err: Error) => void): void {
    this.errorCbs.push(cb);
  }

  /** The devices the engine opened — informational (doctor, status UI). */
  onDevices(cb: (d: EngineDevices) => void): void {
    this.devicesCbs.push(cb);
  }

  /** Engine health counters — informational (doctor, trace consumers). */
  onMetrics(cb: (m: EngineMetrics) => void): void {
    this.metricsCbs.push(cb);
  }

  /**
   * Spawn the engine and complete the hello/ready handshake. Resolves with
   * the engine's capabilities; rejects if no binary, handshake timeout, or
   * protocol version mismatch (all fatal — see module header).
   */
  async start(): Promise<EngineInfo> {
    if (this.state !== 'idle') {
      throw new Error(`EngineClient.start() called twice (state: ${this.state})`);
    }
    if (!this.available) {
      this.state = 'stopped';
      throw new Error(
        'exec-audiod binary not found (set EXEC_ENGINE_PATH, or build it: make engine from the repo root)',
      );
    }
    this.state = 'starting';
    return this.spawnAndHandshake();
  }

  /** Merge a config patch and forward it to the engine (if running). */
  config(patch: EngineConfigPatch): void {
    this.effectiveConfig = { ...this.effectiveConfig, ...patch };
    // A caller may configure a newly constructed client before start().
    // Keep that patch for spawnAndHandshake(), which writes hello first.
    if (this.state === 'idle' || this.state === 'down' || this.state === 'stopped') return;
    void this.write(encodeControl({ t: 'config', ...patch })).catch((err: unknown) =>
      this.handleWriteFailure(err),
    );
  }

  /**
   * Barge-in: the engine instantly drops queued/playing audio and every
   * in-flight play() rejects with EngineFlushedError. Safe to call anytime.
   */
  flush(): void {
    void this.write(encodeControl({ t: 'flush' })).catch((err: unknown) =>
      this.handleWriteFailure(err),
    );
    for (const id of [...this.pendingPlays.keys()]) {
      this.rejectPlay(id, new EngineFlushedError(id));
    }
  }

  /**
   * Stream one utterance to the speakers. Resolves when the engine reports
   * the final sample reached the device ("played"); rejects on flush
   * (EngineFlushedError), engine crash, or a broken chunk stream.
   * `id` must be unique per utterance (the epoch/utterance counter).
   */
  async play(id: number, chunks: AsyncIterable<Buffer>, format: PlayFormat): Promise<void> {
    if (this.state !== 'running') {
      throw new Error(`engine not running (state: ${this.state})`);
    }
    if (this.pendingPlays.has(id)) {
      throw new Error(`utterance id ${id} already playing`);
    }
    const done = new Promise<void>((resolve, reject) => {
      this.pendingPlays.set(id, { resolve, reject, timer: null });
    });
    // A flush can reject `done` while we are still awaiting the next audio
    // chunk below; this no-op handler keeps that from being reported as an
    // unhandled rejection (the caller gets the real rejection from `done`).
    done.catch(() => undefined);

    try {
      await this.write(encodeControl({ t: 'play_begin', id, format }));
      for await (const chunk of chunks) {
        // Flushed or crashed mid-utterance: sending more audio is pointless.
        if (!this.pendingPlays.has(id)) break;
        if (chunk.length > 0) await this.write(encodePlayChunk(id, chunk));
      }
    } catch (err) {
      // The upstream audio stream itself failed. Close the utterance for the engine
      // (it plays what it got) but fail the caller with the stream error.
      if (this.pendingPlays.delete(id)) {
        await this.write(encodeControl({ t: 'play_end', id })).catch(() => false);
        throw err instanceof Error ? err : new Error(String(err));
      }
      // Already rejected by flush/crash - that rejection wins via `done`.
    }
    if (this.pendingPlays.has(id)) {
      await this.write(encodeControl({ t: 'play_end', id }));
      const pending = this.pendingPlays.get(id);
      if (pending) {
        pending.timer = setTimeout(() => {
          this.rejectPlay(id, new EnginePlaybackTimeoutError(id));
          this.terminateUnhealthyChild('audio playback stopped responding');
        }, this.playedTimeoutMs);
      }
    }
    return done;
  }

  /**
   * Shut the engine down for good: polite `shutdown`, SIGKILL after a
   * grace period, no respawn. The client cannot be started again.
   */
  async stop(): Promise<void> {
    this.state = 'stopped';
    this.clearEngineIdleTimer();
    if (this.respawnTimer !== null) {
      clearTimeout(this.respawnTimer);
      this.respawnTimer = null;
    }
    const child = this.child;
    if (!child) return;
    let exitResolved = false;
    const exited = new Promise<void>((resolve) => child.on('exit', () => {
      exitResolved = true;
      resolve();
    }));
    await this.write(encodeControl({ t: 'shutdown' })).catch(() => false);
    const killTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Explicitly bounded below even if the process adapter is already gone.
      }
    }, this.stopGraceMs);
    await Promise.race([
      exited,
      new Promise<void>((resolve) => setTimeout(resolve, this.stopGraceMs + 500)),
    ]);
    clearTimeout(killTimer);
    if (!exitResolved) {
      try { child.kill('SIGKILL'); } catch { /* terminal best effort */ }
    }
    if (this.child === child) this.child = null;
  }

  // --- internals -------------------------------------------------------------

  private spawnAndHandshake(): Promise<EngineInfo> {
    return new Promise<EngineInfo>((resolve, reject) => {
      let child: EngineChildLike;
      try {
        child = this.spawnFn(this.command, this.args);
      } catch (err) {
        this.state = 'down';
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      this.child = child;
      const generation = ++this.childGeneration;
      if (generation > 1) {
        this.restartCount += 1;
        this.diagnostics?.childRestarted(AUDIO_ENGINE_BINARY, generation, this.restartCount, 'respawn');
      }
      if (typeof child.pid === 'number' && child.pid > 0) {
        this.diagnostics?.childStarted(AUDIO_ENGINE_BINARY, child.pid, generation);
      }
      this.decoder = new WireFrameDecoder(); // fresh stream, fresh framing
      child.on('error', (err) => {
        this.handleChildDeath(child, `engine process error: ${err.message}`);
      });
      child.on('exit', (code, signal) => {
        this.diagnostics?.childExited({
          childName: AUDIO_ENGINE_BINARY, exitCode: code, signal, stderrTail: [],
        });
        this.handleChildDeath(child, `engine exited (code ${code}, signal ${signal})`);
      });
      child.stdout?.on('data', (chunk) => this.handleData(child, chunk));

      const timer = setTimeout(() => {
        if (this.readyWaiter) {
          const w = this.readyWaiter;
          this.readyWaiter = null;
          if (this.state !== 'stopped') this.state = 'down';
          this.killChild();
          w.reject(new Error(`engine handshake timed out after ${this.handshakeTimeoutMs} ms`));
        }
      }, this.handshakeTimeoutMs);
      this.readyWaiter = {
        resolve: (info) => {
          clearTimeout(timer);
          resolve(info);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      void this.write(encodeControl({ t: 'hello', v: PROTOCOL_VERSION })).catch((err: unknown) =>
        this.handleWriteFailure(err),
      );
      if (Object.keys(this.effectiveConfig).length > 0) {
        void this.write(encodeControl({ t: 'config', ...this.effectiveConfig })).catch(
          (err: unknown) => this.handleWriteFailure(err),
        );
      }
    });
  }

  private handleData(child: EngineChildLike, chunk: Buffer): void {
    if (child !== this.child) return; // late bytes from a replaced process
    this.armEngineIdleTimer();
    let frames;
    try {
      frames = this.decoder.push(chunk);
    } catch (err) {
      // Corrupt framing cannot be resynchronized: treat as a crash so the
      // normal death/respawn path recovers. Death handling must run while
      // `this.child` still points at `child`, then the process is killed.
      this.emitError(err instanceof Error ? err : new Error(String(err)));
      this.handleChildDeath(child, 'engine stream corrupt');
      try {
        child.kill('SIGKILL');
      } catch {
        /* already dead */
      }
      return;
    }
    for (const frame of frames) {
      const msg = decodeEngineMessage(frame);
      switch (msg.kind) {
        case 'frame':
          for (const cb of this.frameCbs) cb(msg.pcm);
          break;
        case 'control':
          this.handleControl(msg.msg);
          break;
        case 'malformed':
          this.emitError(new Error(`engine sent malformed message: ${msg.detail}`));
          break;
      }
    }
  }

  private handleControl(msg: EngineToCoreControl): void {
    switch (msg.t) {
      case 'ready': {
        if (msg.v !== PROTOCOL_VERSION) {
          // A version mismatch cannot heal by retrying the same binary.
          this.fatal = true;
          const err = new Error(
            `engine protocol mismatch: engine v${msg.v}, client v${PROTOCOL_VERSION}`,
          );
          const w = this.readyWaiter;
          this.readyWaiter = null;
          if (this.state !== 'stopped') this.state = 'down';
          this.killChild();
          this.emitError(err);
          w?.reject(err);
          return;
        }
        this.state = 'running';
        this.everReady = true;
        this.armEngineIdleTimer();
        this.respawnAttempt = 0; // healthy again: backoff starts over
        const w = this.readyWaiter;
        this.readyWaiter = null;
        w?.resolve({ aec: msg.aec });
        break;
      }
      case 'played': {
        const pending = this.pendingPlays.get(msg.id);
        if (pending) {
          this.pendingPlays.delete(msg.id);
          if (pending.timer) clearTimeout(pending.timer);
          pending.resolve();
        }
        break;
      }
      case 'error':
        this.emitError(new Error(`engine: ${msg.message}`));
        break;
      case 'event':
        for (const cb of this.eventCbs)
          cb({
            kind: msg.kind,
            confidence: msg.confidence,
            echo: {
              mic_rms: msg.mic_rms,
              far_rms: msg.far_rms,
              aec_rms: msg.aec_rms,
              echo_correlation: msg.echo_correlation,
            },
          });
        break;
      case 'devices':
        for (const cb of this.devicesCbs) cb({ input: msg.input, output: msg.output });
        break;
      case 'metrics': {
        // Strip the discriminant so subscribers get pure counters.
        const { t: _t, ...metrics } = msg;
        const drops = metrics.outbound_drops;
        if (drops !== undefined) {
          if (drops > this.lastOutboundDrops) {
            this.outboundDropStreak += 1;
            if (this.outboundDropStreak >= 3 && !this.outputDegraded) {
              this.outputDegraded = true;
              this.emitError(new Error('Audio service output is persistently backpressured.'));
            }
          } else {
            this.outboundDropStreak = 0;
            this.outputDegraded = false;
          }
          this.lastOutboundDrops = drops;
        }
        for (const cb of this.metricsCbs) cb(metrics);
        break;
      }
    }
  }

  private handleChildDeath(child: EngineChildLike, reason: string): void {
    if (child !== this.child) return; // stale event from an old process
    this.child = null;
    this.clearEngineIdleTimer();
    const err = new Error(reason);
    if (this.readyWaiter) {
      const w = this.readyWaiter;
      this.readyWaiter = null;
      w.reject(err);
    }
    for (const id of [...this.pendingPlays.keys()]) {
      this.rejectPlay(id, new Error(`utterance ${id} dropped: ${reason}`));
    }
    if (this.state === 'stopped') return; // intentional shutdown, stay quiet
    this.state = 'down';
    this.emitError(err);
    // Only respawn engines that have proven they can start (module header).
    if (this.everReady && !this.fatal) this.scheduleRespawn();
  }

  private scheduleRespawn(): void {
    if (this.respawnTimer !== null || this.state === 'stopped' || this.fatal) return;
    const delay =
      this.respawnDelaysMs[Math.min(this.respawnAttempt, this.respawnDelaysMs.length - 1)];
    this.respawnAttempt += 1;
    this.respawnTimer = setTimeout(() => {
      this.respawnTimer = null;
      if (this.state === 'stopped') return;
      this.state = 'starting';
      this.spawnAndHandshake().then(
        () => {
          // Running again; config was re-sent inside spawnAndHandshake.
        },
        (err: unknown) => {
          this.emitError(err instanceof Error ? err : new Error(String(err)));
          if (this.state !== 'stopped') {
            this.state = 'down';
            this.scheduleRespawn(); // keep trying, backoff capped
          }
        },
      );
    }, delay);
  }

  private killChild(): void {
    const child = this.child;
    this.child = null;
    if (child) {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already dead */
      }
    }
  }

  private write(buf: Buffer): Promise<boolean> {
    if (this.pendingWriteBytes + buf.length > this.maxPendingWriteBytes) {
      return Promise.reject(new Error('audio engine input queue is full'));
    }
    this.pendingWriteBytes += buf.length;
    const operation = this.writeTail.then(() => this.writeNow(buf));
    this.writeTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation.finally(() => {
      this.pendingWriteBytes -= buf.length;
    });
  }

  private writeNow(buf: Buffer): Promise<boolean> {
    const child = this.child;
    const stdin = child?.stdin;
    if (!child || !stdin) return Promise.reject(new Error('audio engine input is unavailable'));
    try {
      if (stdin.write(buf)) return Promise.resolve(true);
    } catch {
      this.terminateUnhealthyChild('audio engine input failed');
      return Promise.reject(new Error('audio engine input failed'));
    }
    if (!stdin.once) {
      this.terminateUnhealthyChild('audio engine input is backpressured');
      return Promise.reject(new Error('audio engine input is backpressured'));
    }
    return new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => {
        stdin.removeListener?.('drain', onDrain);
        this.terminateUnhealthyChild('audio engine input stopped accepting data');
        reject(new Error('audio engine input stopped accepting data'));
      }, this.writeTimeoutMs);
      const onDrain = (): void => {
        clearTimeout(timer);
        if (child !== this.child) {
          reject(new Error('audio engine restarted while writing'));
        } else {
          resolve(true);
        }
      };
      stdin.once?.('drain', onDrain);
    });
  }

  private armEngineIdleTimer(): void {
    this.clearEngineIdleTimer();
    if (this.state !== 'running') return;
    this.engineIdleTimer = setTimeout(() => {
      this.terminateUnhealthyChild('audio engine health heartbeat timed out');
    }, this.engineIdleTimeoutMs);
  }

  private clearEngineIdleTimer(): void {
    if (this.engineIdleTimer) clearTimeout(this.engineIdleTimer);
    this.engineIdleTimer = null;
  }

  private rejectPlay(id: number, error: Error): void {
    const pending = this.pendingPlays.get(id);
    if (!pending) return;
    this.pendingPlays.delete(id);
    if (pending.timer) clearTimeout(pending.timer);
    pending.reject(error);
  }

  private handleWriteFailure(reason: unknown): void {
    const message = reason instanceof Error ? reason.message : 'audio engine input failed';
    this.terminateUnhealthyChild(message);
  }

  private terminateUnhealthyChild(reason: string): void {
    const child = this.child;
    if (!child) return;
    this.handleChildDeath(child, reason);
    try { child.kill('SIGKILL'); } catch { /* child already exited */ }
  }

  private emitError(err: Error): void {
    for (const cb of this.errorCbs) cb(err);
  }
}
