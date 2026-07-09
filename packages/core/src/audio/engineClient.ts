/**
 * EngineClient — owns the voxd child process (PLAN.md Phase 4).
 *
 * Spawns the Rust audio engine, performs the hello/ready handshake, and
 * exposes typed audio I/O to the rest of the core: echo-cancelled mic
 * frames come out, TTS utterances go in, `flush()` is barge-in. This is
 * the only process boundary between the TS core and real audio hardware.
 * Data flow: `voxd stdout → WireFrameDecoder → onFrame/onEvent/play
 * resolution` and `play()/config()/flush() → encode → voxd stdin`.
 *
 * Crash policy: after the first successful handshake, an unexpected exit
 * is surfaced via onError and the engine is respawned with capped backoff
 * (config is re-sent; in-flight plays reject). Failures before the first
 * ready — missing binary, bad version — are fatal: start() rejects and
 * nothing retries, because retrying a misconfiguration cannot help.
 */

import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
  stdin: { write(data: Buffer): boolean } | null;
  /** Engine's stdout; protocol bytes arrive here. */
  stdout: { on(event: 'data', listener: (chunk: Buffer) => void): void } | null;
  /** Process lifecycle events ('exit' fires once when the engine dies). */
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void;
  /** Spawn-level failures (binary missing, EACCES…). */
  on(event: 'error', listener: (err: Error) => void): void;
  /** Force-terminate the engine. */
  kill(signal?: NodeJS.Signals): boolean;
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

const DEFAULT_RESPAWN_DELAYS_MS: readonly number[] = [250, 500, 1000, 2000, 5000];

// --- binary resolution ---------------------------------------------------------

/**
 * Locate the voxd binary. Order: VOX_ENGINE_PATH env var, the repo's
 * release build, the repo's debug build, then a PATH lookup — so a dev
 * checkout "just works" after `cargo build` and a packaged install can
 * ship the binary anywhere and point at it.
 */
function resolveBinary(explicit?: string): { command: string; available: boolean } {
  if (explicit !== undefined) {
    return { command: explicit, available: true }; // caller takes responsibility
  }
  const env = process.env.VOX_ENGINE_PATH;
  if (env !== undefined && env.length > 0) {
    // An explicit env path is intent: never fall through past it.
    return { command: env, available: existsSync(env) };
  }
  // This file lives at packages/core/src/audio/ (or .../dist/audio/); `../..`
  // is the core package root. voxd is a SIBLING package at ../engine in the
  // monorepo layout, so its binaries sit under ../engine/target (see
  // docs/ARCHITECTURE.md).
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const exe = process.platform === 'win32' ? 'voxd.exe' : 'voxd';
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
}

/**
 * Typed client for one voxd process. One instance per session; create,
 * `start()`, then use `play`/`flush`/`onFrame` until `stop()`.
 */
export class EngineClient {
  /** True if a voxd binary was found (or injected); start() fails otherwise. */
  readonly available: boolean;

  private readonly command: string;
  private readonly args: readonly string[];
  private readonly spawnFn: EngineSpawnFn;
  private readonly handshakeTimeoutMs: number;
  private readonly respawnDelaysMs: readonly number[];
  private readonly stopGraceMs: number;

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

  private readonly frameCbs: Array<(pcm: Buffer) => void> = [];
  private readonly eventCbs: Array<(ev: EngineEvent) => void> = [];
  private readonly errorCbs: Array<(err: Error) => void> = [];
  private readonly devicesCbs: Array<(d: EngineDevices) => void> = [];
  private readonly metricsCbs: Array<(m: EngineMetrics) => void> = [];

  constructor(opts: EngineClientOptions = {}) {
    const resolved = resolveBinary(opts.binaryPath);
    this.command = resolved.command;
    this.args = opts.args ?? [];
    this.available = resolved.available;
    this.spawnFn =
      opts.spawnFn ??
      ((command, args) =>
        // stderr ignored: the CLI owns the terminal (Ink) and voxd only
        // writes rare diagnostics there.
        nodeSpawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] }));
    this.handshakeTimeoutMs = opts.handshakeTimeoutMs ?? 5000;
    this.respawnDelaysMs = opts.respawnDelaysMs ?? DEFAULT_RESPAWN_DELAYS_MS;
    this.stopGraceMs = opts.stopGraceMs ?? 1500;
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
        'voxd binary not found (set VOX_ENGINE_PATH, or build it: make engine from the repo root)',
      );
    }
    this.state = 'starting';
    return this.spawnAndHandshake();
  }

  /** Merge a config patch and forward it to the engine (if running). */
  config(patch: EngineConfigPatch): void {
    this.effectiveConfig = { ...this.effectiveConfig, ...patch };
    this.write(encodeControl({ t: 'config', ...patch }));
  }

  /**
   * Barge-in: the engine instantly drops queued/playing audio and every
   * in-flight play() rejects with EngineFlushedError. Safe to call anytime.
   */
  flush(): void {
    this.write(encodeControl({ t: 'flush' }));
    for (const [id, pending] of this.pendingPlays) {
      pending.reject(new EngineFlushedError(id));
    }
    this.pendingPlays.clear();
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
      this.pendingPlays.set(id, { resolve, reject });
    });
    // A flush can reject `done` while we are still awaiting the next TTS
    // chunk below; this no-op handler keeps that from being reported as an
    // unhandled rejection (the caller gets the real rejection from `done`).
    done.catch(() => {});

    this.write(encodeControl({ t: 'play_begin', id, format }));
    try {
      for await (const chunk of chunks) {
        // Flushed or crashed mid-utterance: sending more audio is pointless.
        if (!this.pendingPlays.has(id)) break;
        if (chunk.length > 0) this.write(encodePlayChunk(id, chunk));
      }
    } catch (err) {
      // The TTS stream itself failed. Close the utterance for the engine
      // (it plays what it got) but fail the caller with the stream error.
      if (this.pendingPlays.delete(id)) {
        this.write(encodeControl({ t: 'play_end', id }));
        throw err instanceof Error ? err : new Error(String(err));
      }
      // Already rejected by flush/crash — that rejection wins via `done`.
    }
    if (this.pendingPlays.has(id)) {
      this.write(encodeControl({ t: 'play_end', id }));
    }
    return done;
  }

  /**
   * Shut the engine down for good: polite `shutdown`, SIGKILL after a
   * grace period, no respawn. The client cannot be started again.
   */
  async stop(): Promise<void> {
    this.state = 'stopped';
    if (this.respawnTimer !== null) {
      clearTimeout(this.respawnTimer);
      this.respawnTimer = null;
    }
    const child = this.child;
    if (!child) return;
    const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()));
    this.write(encodeControl({ t: 'shutdown' }));
    const killTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }, this.stopGraceMs);
    await exited;
    clearTimeout(killTimer);
    this.child = null;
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
      this.decoder = new WireFrameDecoder(); // fresh stream, fresh framing
      child.on('error', (err) => {
        this.handleChildDeath(child, `engine process error: ${err.message}`);
      });
      child.on('exit', (code, signal) => {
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
      this.write(encodeControl({ t: 'hello', v: PROTOCOL_VERSION }));
      if (Object.keys(this.effectiveConfig).length > 0) {
        this.write(encodeControl({ t: 'config', ...this.effectiveConfig }));
      }
    });
  }

  private handleData(child: EngineChildLike, chunk: Buffer): void {
    if (child !== this.child) return; // late bytes from a replaced process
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
        for (const cb of this.metricsCbs) cb(metrics);
        break;
      }
    }
  }

  private handleChildDeath(child: EngineChildLike, reason: string): void {
    if (child !== this.child) return; // stale event from an old process
    this.child = null;
    const err = new Error(reason);
    if (this.readyWaiter) {
      const w = this.readyWaiter;
      this.readyWaiter = null;
      w.reject(err);
    }
    for (const [id, pending] of this.pendingPlays) {
      pending.reject(new Error(`utterance ${id} dropped: ${reason}`));
    }
    this.pendingPlays.clear();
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

  private write(buf: Buffer): boolean {
    const stdin = this.child?.stdin;
    if (!stdin) return false;
    try {
      stdin.write(buf);
      return true;
    } catch {
      // EPIPE etc.: the exit handler owns recovery; writes just fail soft.
      return false;
    }
  }

  private emitError(err: Error): void {
    for (const cb of this.errorCbs) cb(err);
  }
}
