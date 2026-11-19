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
import { processDiagnostics, type ChildLifecycleRecorder } from '../diagnostics/recorder.js';
import {
  encodeControl,
  encodePlayChunk,
  PROTOCOL_VERSION,
  type AecKind,
  type EngineConfigPatch,
  type EngineMetrics,
  type EngineToCoreControl,
  type PlayFormat,
} from '../protocol/engine.js';
import { AUDIO_ENGINE_BINARY, DEFAULT_RESPAWN_DELAYS_MS, resolveEngineBinary } from './engineBinary.js';
import {
  EngineFlushedError,
  PlaybackLifecycle,
} from './enginePlayback.js';
import { EngineIdleWatchdog } from './engineIdleWatchdog.js';
import { EngineInbound } from './engineInbound.js';
import type { EngineChildLike, EngineSpawnFn } from './engineProcess.js';
import { EngineSubscriptions, type EngineDevices, type EngineEvent } from './engineSubscriptions.js';
import { EngineWriter } from './engineWriter.js';
import { pcmPlaybackChunks } from './pcmPlaybackChunks.js';

export type { EngineChildLike, EngineSpawnFn } from './engineProcess.js';
export { EngineFlushedError, EnginePlaybackError, EnginePlaybackTimeoutError } from './enginePlayback.js';
export type { EngineDevices, EngineEvent } from './engineSubscriptions.js';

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

// --- client -----------------------------------------------------------------

type State = 'idle' | 'starting' | 'running' | 'down' | 'stopped';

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
  private readonly engineIdleTimeoutMs: number;
  private readonly playedTimeoutMs: number;
  private readonly writer: EngineWriter;
  private readonly idleWatchdog: EngineIdleWatchdog;
  private readonly inbound: EngineInbound;

  private child: EngineChildLike | null = null;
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
  private readonly playback = new PlaybackLifecycle();
  /** Accumulated config; re-sent after every (re)spawn so crashes are seamless. */
  private effectiveConfig: EngineConfigPatch = {};
  private readonly diagnostics: ChildLifecycleRecorder | undefined;
  private childGeneration = 0;
  private restartCount = 0;

  private readonly subscriptions = new EngineSubscriptions();

  constructor(opts: EngineClientOptions = {}) {
    const resolved = resolveEngineBinary(opts.binaryPath);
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
    this.playedTimeoutMs = opts.playedTimeoutMs ?? 30_000;
    this.engineIdleTimeoutMs = opts.engineIdleTimeoutMs ?? 10_000;
    this.diagnostics = opts.diagnostics ?? processDiagnostics();
    this.writer = new EngineWriter(
      () => this.child,
      opts.maxPendingWriteBytes ?? 4 * 1024 * 1024,
      opts.writeTimeoutMs ?? 2000,
      (reason) => this.terminateUnhealthyChild(reason),
    );
    this.idleWatchdog = new EngineIdleWatchdog(this.engineIdleTimeoutMs, () => {
      this.terminateUnhealthyChild('audio engine health heartbeat timed out');
    });
    this.inbound = new EngineInbound(this.playback, this.subscriptions, (message) =>
      this.handleReady(message),
    );
  }

  /** Mic frames: one 640-byte Buffer of echo-cancelled PCM every 20 ms. */
  onFrame(cb: (pcm: Buffer) => void): () => void {
    return this.subscriptions.onFrame(cb);
  }

  /** Perception events (speech_start/speech_end/turn_end — Phase 5). */
  onEvent(cb: (ev: EngineEvent) => void): () => void {
    return this.subscriptions.onEvent(cb);
  }

  /** Engine trouble: crashes, respawns, protocol errors. Advisory only —
   * the client already took the corrective action when this fires. */
  onError(cb: (err: Error) => void): () => void {
    return this.subscriptions.onError(cb);
  }

  /** The devices the engine opened — informational (doctor, status UI). */
  onDevices(cb: (d: EngineDevices) => void): () => void {
    return this.subscriptions.onDevices(cb);
  }

  /** Engine health counters — informational (doctor, trace consumers). */
  onMetrics(cb: (m: EngineMetrics) => void): () => void {
    return this.subscriptions.onMetrics(cb);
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
    void this.writer.write(encodeControl({ t: 'config', ...patch })).catch((err: unknown) =>
      this.handleWriteFailure(err),
    );
  }

  /**
   * Barge-in: the engine instantly drops queued/playing audio and every
   * in-flight play() rejects with EngineFlushedError. Safe to call anytime.
   */
  flush(): void {
    this.playback.rejectAll((identity) => new EngineFlushedError(identity.id));
    if (this.state === 'idle' || this.state === 'down' || this.state === 'stopped') return;
    void this.writer.write(encodeControl({ t: 'flush' })).catch((err: unknown) => this.handleWriteFailure(err));
  }

  /**
   * Stream one utterance to the speakers. Resolves when the engine reports
   * the final sample reached the device ("played"); rejects on flush
   * (EngineFlushedError), engine crash, or a broken chunk stream.
   * `id` is caller-defined. Core adds a never-reused generation to fence
   * late results from a prior use of that numeric id.
   */
  async play(id: number, chunks: AsyncIterable<Buffer>, format: PlayFormat): Promise<void> {
    if (this.state !== 'running') {
      throw new Error(`engine not running (state: ${this.state})`);
    }
    const { identity, done } = this.playback.start(id);

    try {
      await this.writer.write(encodeControl({ t: 'play_begin', ...identity, format }));
      for await (const chunk of pcmPlaybackChunks(chunks, format, done)) {
        // Flushed or crashed mid-utterance: sending more audio is pointless.
        if (!this.playback.isActive(identity)) break;
        if (chunk.length > 0) await this.writer.write(encodePlayChunk(identity, chunk));
      }
    } catch (err) {
      // The upstream audio stream itself failed. Close the utterance for the engine
      // (it plays what it got) but fail the caller with the stream error.
      if (this.playback.dropFromStream(identity)) {
        await this.writer.write(encodeControl({ t: 'play_end', ...identity })).catch(() => false);
        throw err instanceof Error ? err : new Error(String(err));
      }
      // Already rejected by flush/crash - that rejection wins via `done`.
    }
    if (this.playback.isActive(identity)) {
      await this.writer.write(encodeControl({ t: 'play_end', ...identity }));
      this.playback.armTimeout(identity, this.playedTimeoutMs, () => {
        this.terminateUnhealthyChild('audio playback stopped responding');
      });
    }
    return done;
  }

  /**
   * Shut the engine down for good: polite `shutdown`, SIGKILL after a
   * grace period, no respawn. The client cannot be started again.
   */
  async stop(): Promise<void> {
    this.state = 'stopped';
    this.idleWatchdog.clear();
    if (this.respawnTimer !== null) {
      clearTimeout(this.respawnTimer);
      this.respawnTimer = null;
    }
    const child = this.child;
    if (!child) return;
    let exitResolved = false;
    const exited = new Promise<void>((resolve) =>
      child.on('exit', () => {
        exitResolved = true;
        resolve();
      }),
    );
    await this.writer.write(encodeControl({ t: 'shutdown' })).catch(() => false);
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
      try {
        child.kill('SIGKILL');
      } catch {
        /* terminal best effort */
      }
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
        this.diagnostics?.childRestarted(
          AUDIO_ENGINE_BINARY,
          generation,
          this.restartCount,
          'respawn',
        );
      }
      if (typeof child.pid === 'number' && child.pid > 0) {
        this.diagnostics?.childStarted(AUDIO_ENGINE_BINARY, child.pid, generation);
      }
      this.inbound.reset(); // fresh stream, fresh framing
      child.on('error', (err) => {
        this.handleChildDeath(child, `engine process error: ${err.message}`);
      });
      child.on('exit', (code, signal) => {
        this.diagnostics?.childExited({
          childName: AUDIO_ENGINE_BINARY,
          exitCode: code,
          signal,
          stderrTail: [],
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
      void this.writer
        .write(encodeControl({ t: 'hello', v: PROTOCOL_VERSION }))
        .catch((err: unknown) => this.handleWriteFailure(err));
      if (Object.keys(this.effectiveConfig).length > 0) {
        void this.writer
          .write(encodeControl({ t: 'config', ...this.effectiveConfig }))
          .catch((err: unknown) => this.handleWriteFailure(err));
      }
    });
  }

  private handleData(child: EngineChildLike, chunk: Buffer): void {
    if (child !== this.child) return; // late bytes from a replaced process
    this.idleWatchdog.arm(this.state === 'running');
    let frames;
    try {
      frames = this.inbound.read(chunk);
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
    for (const frame of frames) this.inbound.handle(frame);
  }

  private handleReady(message: Extract<EngineToCoreControl, { t: 'ready' }>): void {
    if (message.v !== PROTOCOL_VERSION) {
      // A version mismatch cannot heal by retrying the same binary.
      this.fatal = true;
      const err = new Error(
        `engine protocol mismatch: engine v${message.v}, client v${PROTOCOL_VERSION}`,
      );
      const waiter = this.readyWaiter;
      this.readyWaiter = null;
      if (this.state !== 'stopped') this.state = 'down';
      this.killChild();
      this.emitError(err);
      waiter?.reject(err);
      return;
    }
    this.state = 'running';
    this.everReady = true;
    this.idleWatchdog.arm(true);
    this.respawnAttempt = 0; // healthy again: backoff starts over
    const waiter = this.readyWaiter;
    this.readyWaiter = null;
    waiter?.resolve({ aec: message.aec });
  }

  private handleChildDeath(child: EngineChildLike, reason: string): void {
    if (child !== this.child) return; // stale event from an old process
    this.child = null;
    this.idleWatchdog.clear();
    const err = new Error(reason);
    if (this.readyWaiter) {
      const w = this.readyWaiter;
      this.readyWaiter = null;
      w.reject(err);
    }
    this.playback.rejectAll((identity) => new Error(`utterance ${identity.id} dropped: ${reason}`));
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

  private handleWriteFailure(reason: unknown): void {
    const message = reason instanceof Error ? reason.message : 'audio engine input failed';
    this.terminateUnhealthyChild(message);
  }

  private terminateUnhealthyChild(reason: string): void {
    const child = this.child;
    if (!child) return;
    this.handleChildDeath(child, reason);
    try {
      child.kill('SIGKILL');
    } catch {
      /* child already exited */
    }
  }

  private emitError(err: Error): void {
    this.subscriptions.emitError(err);
  }
}
