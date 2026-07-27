/**
 * Sidecar entry — the headless exec core for the native (Tauri) shell.
 *
 * Boots the same stack as `exec voice` (engine → voice → session) but with no
 * Ink UI and no interactivity: the native app is the face, this process is the
 * brain. It exists so the Tauri shell can drive the real agent/voice pipeline
 * instead of its fake native one. stdout carries the NDJSON protocol ONLY
 * (`src/sidecar/protocol.ts`); every diagnostic goes to stderr.
 * Data flow: `host stdin line → parseHostToSidecar → DialogueController /
 * VoxSession` and `Snapshot changes + kernel bus events + mic RMS →
 * encodeSidecarToHost → host stdout`.
 */

import { createInterface } from 'node:readline';
import { loadRepoDotenv } from '../env.js';
import {
  applyEnv,
  loadConfig,
  resolveBrainModel,
  resolvedTracePath,
  voiceConfig,
  type VoxConfig,
} from '../config.js';
import { HostedInferenceClient } from '../inference/client.js';
import { HostedCompletionProvider } from '../inference/hostedCompletionProvider.js';
import { newSessionId, type CanonicalEvent } from '../core/events.js';
import { DualChannelParser } from '../core/dualChannelParser.js';
import type { Snapshot } from '../protocol/client.js';
import { TraceLogger } from '../core/traceLogger.js';
import { ensureModels } from '../audio/models.js';
import { EngineClient } from '../audio/engineClient.js';
import { createVoiceStack } from '../voice/factory.js';
import { DialogueController } from '../voice/dialogue.js';
import { ThreadSession } from '../core/threadSession.js';
import { ExecmClient } from '../memory/execmClient.js';
import type { MemoryClient } from '../memory/MemoryClient.js';
import { join } from 'node:path';
import { CONFIG_DIR } from '../config.js';
import { SidecarMemoryService } from './memoryService.js';
import { VoxAccessTokenHolder } from './voxAccessToken.js';
import { CoreRuntime } from './runtime.js';
import { MAX_PARALLEL_TURNS, SessionRegistry } from './sessionRegistry.js';
import {
  PROTOCOL_VERSION,
  encodeSidecarToHost,
  parseHostToSidecar,
  type HostToSidecar,
  type SidecarToHost,
} from './protocol.js';

// --- output channels --------------------------------------------------------

/** Write one protocol line to the host. The ONLY stdout writer in this
 * process — anything else on stdout would corrupt the NDJSON stream.
 * `onFlushed` fires once the line reached the pipe (used by fatal(), which
 * must not exit before its last line is actually delivered). */
function send(msg: SidecarToHost, onFlushed?: () => void): void {
  process.stdout.write(encodeSidecarToHost(msg), onFlushed);
}

/** Human diagnostics for the host's log file. Never stdout. */
function diag(msg: string): void {
  process.stderr.write(`[sidecar] ${msg}\n`);
}

/** Protocol-level death: `fatal` is the LAST stdout line, then exit(1).
 * The host reacts by restarting the sidecar or falling back to native.
 * Two constraints make this more than `send + exit`:
 * - stdout to a pipe is ASYNC (notably on macOS) and `process.exit`
 *   discards queued writes, so we exit from the write callback — otherwise
 *   a congested pipe silently drops the one line that explains the death
 *   and the host sees only a bare EOF ('sidecar exited', no cause).
 * - `shuttingDown` is latched first so the snapshot/event/level
 *   subscriptions stop writing: fatal must stay the last line. */
function fatal(message: string): void {
  if (shuttingDown) return; // a fatal/shutdown is already on its way out
  shuttingDown = true;
  diag(`fatal: ${message}`);
  send({ t: 'fatal', message }, () => process.exit(1));
  // Backstop: if the pipe never drains (host reader gone/wedged), exit
  // anyway after 2 s. unref'd so the timer itself can't keep us alive.
  setTimeout(() => process.exit(1), 2000).unref();
}

// --- crash guards -----------------------------------------------------------
// A crash anywhere in the stack must still leave the host one parseable
// `fatal` line; a silent exit looks identical to a wedge and forces the host
// to guess. Registered before boot so even import-time async errors are caught.

process.on('uncaughtException', (err) => {
  diag(`uncaughtException: ${err?.stack ?? String(err)}`);
  fatal(`uncaught exception: ${err instanceof Error ? err.message : String(err)}`);
});

process.on('unhandledRejection', (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  diag(`unhandledRejection: ${err.stack ?? err.message}`);
  fatal(`unhandled rejection: ${err.message}`);
});

// --- runtime state -----------------------------------------------------------

/** Everything the dispatcher drives, assembled once by boot(). Null until
 * `ready` has been sent — commands that arrive earlier wait in `pending`. */
interface Runtime {
  core: CoreRuntime;
  registry: SessionRegistry<ThreadSession>;
  /** Compatibility target until session-aware protocol routing lands in T20. */
  session: ThreadSession;
  /** Domain API for Hub memory commands. Kept separate from `send_text`. */
  memory: SidecarMemoryService;
}

let rt: Runtime | null = null;
const voxAccessToken = new VoxAccessTokenHolder((min_validity_seconds, observed_generation) => {
  send({ t: 'auth_token_required', min_validity_seconds, observed_generation });
});
/** Commands received before boot finished; drained right after `ready`. */
const pending: HostToSidecar[] = [];
/** stdin closed (host died / piped input ended) before boot finished. */
let stdinClosedEarly = false;
/** Guards the shutdown path against double entry (message + stdin close). */
let shuttingDown = false;

// --- stdin: NDJSON command stream ---------------------------------------------

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });

rl.on('line', (raw) => {
  const line = raw.trim();
  if (!line) return; // keep-alive newlines are harmless
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    diag('ignoring non-JSON stdin line');
    return;
  }
  const msg = parseHostToSidecar(value);
  if (!msg) {
    const label =
      typeof value === 'object' && value !== null && 't' in value && typeof value.t === 'string'
        ? value.t
        : 'unknown';
    diag(`ignoring invalid message type=${label.slice(0, 40)}`);
    return;
  }
  // hello is handled immediately (even mid-boot) so a version mismatch can
  // abort before the expensive stack finishes coming up.
  if (msg.t === 'hello') {
    if (msg.v !== PROTOCOL_VERSION) {
      fatal(`protocol version mismatch: host v${msg.v}, sidecar v${PROTOCOL_VERSION}`);
    }
    return;
  }
  // Auth is runtime infrastructure, not a user command. Apply it during boot so
  // hosted connectors are ready before the first queued turn is replayed.
  if (msg.t === 'auth_session') {
    voxAccessToken.update(msg.access_token, msg.expires_at, msg.generation);
    return;
  }
  if (msg.t === 'auth_cleared') {
    voxAccessToken.clear();
    return;
  }
  if (rt === null) {
    pending.push(msg); // boot still running; replay in order once ready
    return;
  }
  dispatch(rt, msg);
});

// stdin EOF means the host is gone (or a test's piped input ended): treat it
// exactly like a shutdown command so execd never outlives its host.
rl.on('close', () => {
  if (rt === null) {
    stdinClosedEarly = true;
    return;
  }
  diag('stdin closed — shutting down');
  void shutdown(rt);
});

/** Route one validated host command to the voice/session layer. Everything
 * here is fire-and-forget by design: turns run in the background while stdin
 * keeps flowing (interrupt/permission must land mid-turn). */
function sessionFor(r: Runtime, sessionId?: string): ThreadSession | null {
  return sessionId ? r.registry.get(sessionId) : r.registry.focused();
}

function claimActiveVoice(r: Runtime, sessionId?: string): boolean {
  const session = sessionFor(r, sessionId);
  if (!session || session !== r.registry.focused()) return false;
  r.core.voice.claimVoice(session.sessionId, session);
  return true;
}

function attachSession(sessionId: string, session: ThreadSession, voice: DialogueController): void {
  session.subscribe((snapshot) => {
    if (!shuttingDown) {
      send({
        t: 'snapshot',
        session_id: sessionId,
        snapshot: capSnapshotForHost(snapshot, voice.lockEnabled),
      });
    }
  });
  session.kernel.bus.subscribe((event) => {
    if (!shuttingDown) forwardEventToHost(sessionId, event);
  });
}

function dispatch(r: Runtime, msg: HostToSidecar): void {
  switch (msg.t) {
    case 'auth_session':
      voxAccessToken.update(msg.access_token, msg.expires_at, msg.generation);
      break;
    case 'auth_cleared':
      voxAccessToken.clear();
      break;
    case 'hello':
      // Unreachable: the rl.on('line') handler returns on EVERY hello (first,
      // duplicate, mid-boot) before anything is queued or dispatched, so no
      // hello can ever reach `pending` or this switch. The case exists only
      // to keep the switch exhaustive over HostToSidecar.
      break;
    case 'open_session':
      void r.registry.open({
        sessionId: msg.session_id,
        cwd: msg.cwd,
        title: msg.title,
      }).then((session) => attachSession(msg.session_id, session, r.core.voice)).catch((error) => {
        diag(`open_session ${msg.session_id} failed: ${errorMessage(error)}`);
      });
      break;
    case 'close_session':
      captionParsers.delete(msg.session_id);
      void r.registry.close(msg.session_id);
      break;
    case 'focus_session': {
      try {
        r.registry.focus(msg.session_id);
      } catch (error) {
        diag(errorMessage(error));
      }
      break;
    }
    case 'release_voice':
      r.core.voice.releaseVoice();
      break;
    case 'talk_key':
      if (claimActiveVoice(r, msg.session_id)) r.core.voice.onTalkKey();
      break;
    case 'ptt_start':
      if (claimActiveVoice(r, msg.session_id)) r.core.voice.startPushToTalk();
      break;
    case 'ptt_stop':
      r.core.voice.stopPushToTalk();
      break;
    case 'lock_start':
      if (claimActiveVoice(r, msg.session_id)) r.core.voice.startLock();
      break;
    case 'lock_stop':
      r.core.voice.releaseVoice();
      break;
    case 'set_practice':
      // Onboarding text-only demo: mute this controller's voice AND drop tools
      // on the session — the agent still runs and replies in text, but plays no
      // audio and takes no actions.
      r.core.voice.setPractice(msg.on);
      sessionFor(r, msg.session_id)?.setPractice(msg.on);
      break;
    case 'reset_session':
      // Onboarding finished: wipe the practice exchange so the real session is pristine.
      sessionFor(r, msg.session_id)?.reset();
      break;
    case 'barge_in':
      if (claimActiveVoice(r, msg.session_id)) r.core.voice.bargeIn();
      break;
    case 'send_text':
      // Typed Hub composer input. Memory Hub requests have their own messages
      // and must never share this user-turn path.
      {
        const session = sessionFor(r, msg.session_id);
        if (session) void r.registry.enqueueTurn(session, msg.text);
      }
      break;
    case 'set_model_profile':
      sessionFor(r, msg.session_id)?.setModelProfile(msg.profile);
      break;
    case 'memory_search':
      void r.memory.search(msg.query, msg.kind);
      break;
    case 'memory_get':
      void r.memory.get(msg.id);
      break;
    case 'memory_list':
      void r.memory.list(msg.filters, msg.limit, msg.cursor);
      break;
    case 'memory_create':
      void r.memory.create(msg.node, msg.edges);
      break;
    case 'memory_update':
      void r.memory.update(msg.id, msg.patch);
      break;
    case 'memory_delete':
      void r.memory.delete(msg.id);
      break;
    case 'memory_pin':
      void r.memory.setPinned(msg.id, msg.pinned);
      break;
    case 'memory_forget':
      void r.memory.forget(msg.id);
      break;
    case 'memory_get_stats':
      void r.memory.getStats();
      break;
    case 'interrupt':
      void sessionFor(r, msg.session_id)?.interrupt();
      break;
    case 'permission':
      sessionFor(r, msg.session_id)?.respondPermission(msg.approved);
      break;
    case 'shutdown':
      void shutdown(r);
      break;
  }
}

// --- boot helpers -------------------------------------------------------------

/** Hosted inference uses the existing native, memory-only Exec access token.
 * Provider selection remains a preference; provider credentials never enter
 * this process. */
function resolveBrainHeadless(cfg: VoxConfig): { cfg: VoxConfig; label: string } {
  cfg.brainModel = resolveBrainModel(cfg);
  return { cfg, label: cfg.brain };
}

function hostedAuthPresent(): boolean {
  return voxAccessToken.get(0) !== null;
}

/** RMS of one 20 ms s16le mic frame, normalized to 0..1 for `level`. */
function frameRms(pcm: Buffer): number {
  const samples = pcm.length >> 1; // 2 bytes per sample
  if (samples === 0) return 0;
  let sum = 0;
  for (let i = 0; i < pcm.length; i += 2) {
    const s = pcm.readInt16LE(i);
    sum += s * s;
  }
  const rms = Math.sqrt(sum / samples) / 32768;
  return rms > 1 ? 1 : rms;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// --- host-bound filtering -------------------------------------------------------
// The host renders one-line summaries; the full `raw` tool output exists for
// detail views only. Snapshots re-serialize EVERY tool's raw on EVERY change
// (many per turn), so an uncapped raw (e.g. `cat` of a huge file) would turn
// each snapshot line into hundreds of megabytes: seconds of JSON.stringify
// per publish, gigabytes through the pipe, and matching allocations in the
// host's line reader. Everything the host receives is therefore clipped here.

/** Upper bound (chars) for a tool `raw` payload as forwarded to the host —
 * generous for a detail pane, harmless on the wire. */
const RAW_MAX_CHARS = 16_384;

/** Oversized object raws → their clipped replacement, cached so the many
 * snapshots re-publishing the same raw don't re-serialize it every time.
 * (WeakMap: entries vanish with the originals; no leak across turns.) */
const cappedRaws = new WeakMap<object, string>();

/** Clip one raw payload to {@link RAW_MAX_CHARS}. Strings are clipped
 * directly; objects are measured/replaced by their JSON text. Small values
 * pass through untouched (===), letting callers skip cloning. */
function capRaw(raw: unknown): unknown {
  if (typeof raw === 'string') {
    return raw.length > RAW_MAX_CHARS ? clipTail(raw) : raw;
  }
  if (raw === null || typeof raw !== 'object') return raw;
  const cached = cappedRaws.get(raw);
  if (cached !== undefined) return cached;
  const json = JSON.stringify(raw) ?? '';
  if (json.length <= RAW_MAX_CHARS) return raw;
  const clipped = clipTail(json);
  cappedRaws.set(raw, clipped);
  return clipped;
}

/** `s` cut at the cap with an exact note of how much was dropped. */
function clipTail(s: string): string {
  return `${s.slice(0, RAW_MAX_CHARS)}… [raw truncated: ${s.length - RAW_MAX_CHARS} more chars]`;
}

/**
 * Rewrite one snapshot for the host (originals are shared with the core and
 * NEVER mutated — oversized parts are replaced in a shallow copy):
 * - every tool line's `raw` is clipped to {@link RAW_MAX_CHARS};
 * - `idle` presents as `locked` while hands-free is engaged. The core passes
 *   through 'idle' at every hands-free turn boundary (doTurn ends at idle
 *   before dialogue.ts settles back to 'locked'), and a typed send_text turn
 *   never settles at all — but the host treats Idle as session end (pill
 *   hides, mode clears), so a hands-free session must never present it.
 */
function capSnapshotForHost(snapshot: Snapshot, lockEngaged: boolean): Snapshot {
  let out = snapshot;
  const tools = snapshot.currentTurn?.tools ?? [];
  if (tools.some((t) => t.raw !== capRaw(t.raw))) {
    out = {
      ...out,
      currentTurn: {
        ...(out.currentTurn as NonNullable<Snapshot['currentTurn']>),
        tools: tools.map((t) => {
          const raw = capRaw(t.raw);
          return raw === t.raw ? t : { ...t, raw };
        }),
      },
    };
  }
  if (out.state === 'idle' && lockEngaged) out = { ...out, state: 'locked' };
  return out;
}

/** Splits streamed assistant deltas into spoken vs. screen for the host's
 * caption; reset at every turn_start so tag state never leaks across turns. */
const captionParsers = new Map<string, DualChannelParser>();

/**
 * Forward one kernel event to the host, filtered:
 * - `assistant_text_delta`: raw deltas carry the dual-channel markup
 *   (`<spoken>`/`<screen>`) that no exec UI ever shows verbatim — the host
 *   caption must not either. Only the spoken channel is forwarded; deltas
 *   that were entirely screen detail (diffs, listings) are dropped.
 * - `assistant_text_final`: anything the splitter still buffers is released
 *   first as one last delta so the caption never loses trailing words.
 * - `tool_result`: `raw` clipped (see capRaw) — the event would otherwise be
 *   one giant NDJSON line for a big tool output.
 * Everything else passes through verbatim.
 */
function forwardEventToHost(sessionId: string, event: CanonicalEvent): void {
  let captionParser = captionParsers.get(sessionId);
  if (!captionParser) {
    captionParser = new DualChannelParser();
    captionParsers.set(sessionId, captionParser);
  }
  switch (event.type) {
    case 'turn_start':
      captionParser.reset();
      break;
    case 'assistant_text_delta': {
      const spoken = captionParser.push(String(event.payload.text ?? '')).spoken;
      if (!spoken) return; // screen-only detail: nothing for the caption
      send({ t: 'event', session_id: sessionId, event: { ...event, payload: { ...event.payload, text: spoken } } });
      return;
    }
    case 'assistant_text_final': {
      const tail = captionParser.flush().spoken;
      if (tail) {
        send({
          t: 'event',
          session_id: sessionId,
          event: { ...event, type: 'assistant_text_delta', payload: { text: tail } },
        });
      }
      break;
    }
    case 'tool_result': {
      const raw = capRaw(event.payload.raw);
      if (raw !== event.payload.raw) {
        send({ t: 'event', session_id: sessionId, event: { ...event, payload: { ...event.payload, raw } } });
        return;
      }
      break;
    }
    default:
      break;
  }
  send({ t: 'event', session_id: sessionId, event });
}

// --- boot ----------------------------------------------------------------------

/**
 * Bring up the full stack — the same sequence as `cmdVoice` in src/index.tsx
 * minus everything interactive (Ink, onboarding, pickers). Degradations that
 * cmdVoice prints to the terminal go to stderr here; only errors that leave
 * the session unusable are fatal.
 */
async function boot(): Promise<Runtime> {
  loadRepoDotenv();
  const base = applyEnv(loadConfig()); // defaults ← ~/.exec/config.json ← env
  base.voice = true;
  const { cfg, label: brainLabel } = resolveBrainHeadless(base);

  const engine = new EngineClient();
  // Engine trouble (crash → respawn) is self-healing inside the client;
  // surfacing it on stderr keeps the host's log honest without a new message.
  engine.onError((err) => diag(`engine: ${err.message}`));
  // Tunables ride the config channel; the client re-sends them after every
  // (re)spawn, so setting them before start() is safe. The perception MODEL
  // paths are deliberately absent here — they arrive via a second config
  // patch once the background download below finishes (config() merges).
  engine.config({
    vad_confidence: cfg.sileroVadConfidence,
    vad_start_ms: cfg.sileroVadStartMs,
    vad_stop_ms: cfg.sileroVadStopMs,
    semantic_silence_ms: cfg.smartTurnSilenceMs,
    fallback_ms: cfg.smartTurnFallbackMs,
    pre_speech_ms: cfg.smartTurnPreSpeechMs,
  });

  // Mic level tap for the host's waveform. EngineClient fans frames out to
  // every onFrame subscriber, so this OBSERVES the same frames the dialogue
  // loop consumes — nothing is stolen from capture. RMS over 320 samples per
  // frame is trivially cheap; the 33 ms gate keeps stdout ≤ ~30 lines/sec.
  let lastLevelAt = 0;
  engine.onFrame((pcm) => {
    if (rt === null || shuttingDown) return; // protocol not live yet / ending
    const now = Date.now();
    if (now - lastLevelAt < 33) return;
    lastLevelAt = now;
    send({ t: 'level', v: frameRms(pcm) });
  });

  // Local memory engine (planning/features/2026-07-10-local-memory-engine.md):
  // opt-in, best-effort. A missing/broken `execm` binary must never block boot
  // — the session simply runs with the default `NullMemoryClient`.
  let memory: MemoryClient | undefined;
  let execm: ExecmClient | undefined;
  if (cfg.memoryEnabled) {
    const client = new ExecmClient({
      dataDir: join(CONFIG_DIR, 'memory'),
      devPlaintext: cfg.memoryDevPlaintext,
    });
    try {
      await client.start();
      try {
        await client.indexWorkspace(cfg.cwd, cfg.cwd);
      } catch (error) {
        diag(`memory code index unavailable (${errorMessage(error)}) — memory notes remain available`);
      }
      memory = client;
      execm = client;
    } catch (err: any) {
      diag(`memory engine unavailable (${err?.message ?? err}) — running without execm`);
    }
  }

  const inferenceClient = new HostedInferenceClient({
    baseURL: process.env.EXEC_API_BASE_URL ?? 'http://127.0.0.1:8080',
    tokens: voxAccessToken,
  });
  const providers = [
    new HostedCompletionProvider('anthropic', inferenceClient),
    new HostedCompletionProvider('openai', inferenceClient),
  ];
  const { stt, tts, playFormat } = createVoiceStack(cfg, inferenceClient);
  const voice = new DialogueController(engine, stt, tts, {
    playFormat,
    prerollMs: cfg.lockPrerollMs,
    playbackBargeInSustainMs: cfg.playbackBargeInSustainMs,
    playbackBargeInMinRms: cfg.playbackBargeInMinRms,
    playbackBargeInMaxEchoCorrelation: cfg.playbackBargeInMaxEchoCorrelation,
    onPartialTranscript: (partial) => voice.orch?.onStablePartial?.(partial),
  });
  await voice.start(); // never throws — degrades to keyboard-only mode
  if (!voice.micAvailable) {
    diag(`voice engine unavailable — ${voice.audioError ?? 'unknown error'} (keyboard-only)`);
  }

  const core = new CoreRuntime({
    config: cfg,
    engine,
    voice,
    inference: inferenceClient,
    memory,
    memoryEngine: execm,
    providers,
  });
  const registry = new SessionRegistry<ThreadSession>(
    (input) => {
      const logger = new TraceLogger(resolvedTracePath(cfg), {
        sessionId: input.sessionId,
        brain: cfg.brain,
        voiceConfig: voiceConfig(cfg),
      });
      return new ThreadSession({
        runtime: core,
        sessionId: input.sessionId,
        cwd: input.cwd,
        title: input.title,
        logger,
        hooks: { onNarration: (nt, opts) => voice.speakFor(input.sessionId, nt, opts) },
      });
    },
    MAX_PARALLEL_TURNS,
    (sessionId, queued) => send({ t: 'queue_state', session_id: sessionId, queued }),
    () => {},
    () => voice.releaseVoice(),
  );
  const defaultSessionId = newSessionId();
  const session = await registry.open({
    sessionId: defaultSessionId,
    cwd: cfg.cwd,
    title: 'Desktop',
  });
  registry.focus(defaultSessionId);

  const memoryApi = new SidecarMemoryService({
    session,
    execm,
    emit: (event) => send({ t: 'event', session_id: defaultSessionId, event }),
    diag,
  });

  // ready goes out BEFORE the snapshot/event subscriptions so the host's
  // first protocol lines are always: ready, then the initial snapshot.
  send({
    t: 'ready',
    v: PROTOCOL_VERSION,
    session_id: session.kernel.sessionId, // the id every CanonicalEvent carries
    voice_ok: hostedAuthPresent(),
    engine_ok: voice.micAvailable,
    brain: brainLabel,
    model: session.snapshot().model,
  });

  // Perception models (Silero VAD + Smart Turn) provision in the BACKGROUND,
  // strictly AFTER `ready`: a first-run download (~10.6 MB) can outlast the
  // host's 15 s handshake timeout, which would get a perfectly healthy
  // sidecar killed mid-fetch on every launch. Missing models are already the
  // documented non-fatal degradation — push-to-talk works, only handsfree
  // endpointing is off until the config patch lands (EngineClient.config
  // merges patches and re-sends them after every respawn, so late is safe).
  void ensureModels().then(
    (models) => {
      if (shuttingDown) return;
      engine.config({
        silero_model: models.sileroModel,
        smart_turn_model: models.smartTurnModel,
      });
      diag('perception models ready — handsfree endpointing on');
    },
    (err: unknown) =>
      diag(`perception models unavailable (${errorMessage(err)}) — handsfree endpointing off`),
  );

  // Snapshot flow: VoxSession publishes a fresh full object on every change;
  // subscribe() fires immediately, giving the host its initial state. Two
  // host-side rewrites (see capSnapshotForHost): oversized tool `raw`
  // payloads are clipped, and turn-boundary 'idle' presents as 'locked'
  // while hands-free is engaged.
  session.subscribe((snapshot) => {
    if (!shuttingDown) {
      send({ t: 'snapshot', session_id: defaultSessionId, snapshot: capSnapshotForHost(snapshot, voice.lockEnabled) });
    }
  });
  // Event flow: the kernel's bus is public (`session.kernel.bus`), so the
  // sidecar subscribes like trace/UI projection does — no core changes needed.
  // Replay/eval narration may also subscribe elsewhere, but live speech is
  // owned by the Live Host path. Events stream live during turns for token-level UI;
  // forwardEventToHost clips oversized payloads and strips the dual-channel
  // markup from streamed deltas.
  session.kernel.bus.subscribe((event) => {
    if (!shuttingDown) forwardEventToHost(defaultSessionId, event);
  });

  return { core, registry, session, memory: memoryApi };
}

// --- shutdown --------------------------------------------------------------------

/**
 * Clean stop: hands-free off, dialogue loop down, session detached, engine
 * child reaped — then exit 0. A hard-exit timer backstops a wedged teardown
 * (the host SIGKILLs after its own grace period anyway).
 */
async function shutdown(r: Runtime): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  diag('shutting down');
  const hardExit = setTimeout(() => process.exit(0), 4000);
  hardExit.unref(); // must not keep the process alive on its own
  try {
    r.core.voice.stopLock();
    r.core.voice.stop(); // cancels capture; fires engine.stop() without awaiting
    await r.registry.stopAll();
    // Await the engine exit ourselves so execd never outlives the sidecar
    // (voice.stop's engine stop is fire-and-forget). stop() is idempotent.
    await r.core.engine.stop();
  } catch (err) {
    diag(`teardown error (exiting anyway): ${errorMessage(err)}`);
  }
  process.exit(0);
}

// --- main --------------------------------------------------------------------------

boot().then(
  (runtime) => {
    rt = runtime;
    // Commands (and possibly a shutdown / early stdin EOF) queued during boot
    // replay in arrival order now that the stack can act on them.
    for (const msg of pending.splice(0)) dispatch(runtime, msg);
    if (stdinClosedEarly && !shuttingDown) {
      diag('stdin closed during boot — shutting down');
      void shutdown(runtime);
    }
  },
  (err: unknown) => {
    diag(`boot failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    fatal(`boot failed: ${errorMessage(err)}`);
  },
);
