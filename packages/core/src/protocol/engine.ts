/**
 * Engine protocol v3 - the TypeScript side of the exec-audiod wire format.
 *
 * Mirror of `engine/execd/src/protocol.rs`; the two files must stay in
 * lockstep and this one is the single source of truth on the TS side.
 * Everything that crosses the exec-audiod child process's stdin/stdout is encoded
 * or decoded here, and nowhere else. Data flow:
 * `core → encodeControl/encodePlayChunk → exec-audiod stdin` and
 * `exec-audiod stdout → WireFrameDecoder → decodeEngineMessage → core`.
 *
 * Wire format (little-endian): every message is
 * `[u32 len][u8 type][payload]` where `len = 1 + payload length`.
 * Type 0x01 = UTF-8 JSON control object (both directions, discriminant "t").
 * Type 0x02 = engine→core mic audio: 20 ms of 24 kHz mono s16le (960 bytes).
 * Type 0x03 = core→engine playback audio:
 * `[u32 utterance id][u64 play generation][audio bytes]`.
 */

// --- protocol constants ----------------------------------------------------

/** Protocol version this module speaks; sent in `hello`, checked in `ready`. */
export const PROTOCOL_VERSION = 3;

/** Maximum playback lifecycles accepted before their terminal result. */
export const MAX_ACTIVE_PLAYS = 16;

/** Internal exec-audiod AEC/VAD sample rate. Provider uplink frames use 24 kHz. */
export const SAMPLE_RATE = 16_000;

/** PCM sample rate of engine-to-core microphone frames. */
export const UPLINK_SAMPLE_RATE = 24_000;

/** Samples per exported mic frame: 20 ms at 24 kHz. */
export const FRAME_SAMPLES = 480;

/** Byte length of one mic frame payload (480 samples × 2 bytes). */
export const FRAME_BYTES = 960;

/** Message type byte: JSON control object (both directions). */
export const MSG_CONTROL = 0x01;

/** Message type byte: engine→core mic audio frame. */
export const MSG_FRAME = 0x02;

/** Message type byte: core→engine playback audio chunk. */
export const MSG_PLAY_CHUNK = 0x03;

/** Longest legal message; larger prefixes mean the stream is corrupt. */
export const MAX_MSG_LEN = 16 * 1024 * 1024;

// --- control message types ---------------------------------------------------

/** Encoding of one utterance's playback audio, declared in `play_begin`. */
export type PlayFormat = 'pcm16k' | 'pcm24k';

/** A specific use of a caller-provided numeric utterance id. */
export interface PlayIdentity {
  id: number;
  generation: number;
}

/** Which echo-cancellation backend the engine runs (reported in `ready`). */
export type AecKind = 'webrtc' | 'speex' | 'none';

/** Perception event kinds emitted by the engine's in-process Silero VAD
 * and local silence fallback. */
export type EngineEventKind = 'speech_start' | 'speech_end' | 'turn_end';

/** Native acoustic metrics attached to perception events when the Rust
 * engine has both mic samples and the playback render reference. */
export interface EchoMetrics {
  /** Raw microphone RMS before AEC, normalized 0..1. */
  mic_rms?: number;
  /** Far-end/playback reference RMS, normalized 0..1. */
  far_rms?: number;
  /** Echo-cancelled microphone RMS after AEC, normalized 0..1. */
  aec_rms?: number;
  /** Absolute normalized mic↔playback correlation; high means likely echo. */
  echo_correlation?: number;
}

/**
 * Partial runtime configuration for the engine. Send only the keys you want
 * to change; the engine merges patches and ignores unknown keys. Perception
 * keys take effect as soon as the model paths load (engine-side detector).
 */
export interface EngineConfigPatch {
  /** Ship every mic frame (default true); false gates shipping to speech
   * (speech_start minus preroll … speech_end plus tail). */
  ship_all?: boolean;
  /** Hard privacy stop at the exec-audiod boundary. */
  muted?: boolean;
  /** While muted, still report `speech_start` and never audio (default false). */
  watch_speech?: boolean;
  /** Path to the Silero VAD ONNX model (see src/audio/models.ts). */
  silero_model?: string;
  /** Silero speech probability threshold, 0..1. */
  vad_confidence?: number;
  /** Sustained speech before `speech_start`, in ms. */
  vad_start_ms?: number;
  /** Sustained silence before `speech_end`, in ms. */
  vad_stop_ms?: number;
  /** Hard silence fallback that forces `turn_end`, in ms. */
  fallback_ms?: number;
  /** Audio to keep from before `speech_start`, in ms. */
  pre_speech_ms?: number;
}

/** Every JSON control message the core may send the engine. */
export type CoreToEngineControl =
  | { t: 'hello'; v: number }
  | ({ t: 'config' } & EngineConfigPatch)
  | { t: 'flush' }
  | { t: 'shutdown' }
  | ({ t: 'play_begin'; format: PlayFormat } & PlayIdentity)
  | ({ t: 'play_end' } & PlayIdentity);

/**
 * Engine health counters (`metrics` message). Extensible: the engine may
 * add fields in future versions, so all fields are optional here.
 */
export interface EngineMetrics {
  /** Total 20 ms mic frames captured since engine startup (>= frames
   * shipped whenever `ship_all: false` gating is active). */
  frames_captured?: number;
  /** Milliseconds of decoded audio queued in the engine's output ring. */
  ring_ms?: number;
  /** Mic samples dropped because the pipeline stalled. */
  input_overruns?: number;
  /** Speaker samples zero-filled because playback data arrived late. */
  output_underruns?: number;
  /** Messages dropped because bounded engine stdout queues were saturated. */
  outbound_drops?: number;
}

/** Every JSON control message the engine may send the core. */
export type EngineToCoreControl =
  | { t: 'ready'; v: number; aec: AecKind }
  | ({ t: 'played' } & PlayIdentity)
  | { t: 'devices'; input: string; output: string }
  /** A play identity makes the error terminal. Id-less errors stay advisory. */
  | { t: 'error'; message: string }
  | ({ t: 'error'; message: string } & PlayIdentity)
  | ({ t: 'metrics' } & EngineMetrics)
  | ({ t: 'event'; kind: EngineEventKind; confidence?: number } & EchoMetrics);

// --- encoding ---------------------------------------------------------------

/**
 * Frame a raw payload into one wire message `[len][type][payload]`.
 * The one place the length prefix is computed on the TS side.
 */
export function encodeMessage(msgType: number, payload: Buffer): Buffer {
  const out = Buffer.allocUnsafe(5 + payload.length);
  out.writeUInt32LE(1 + payload.length, 0);
  out.writeUInt8(msgType, 4);
  payload.copy(out, 5);
  return out;
}

/** Encode a core→engine control message, framed and ready for stdin. */
export function encodeControl(msg: CoreToEngineControl): Buffer {
  return encodeMessage(MSG_CONTROL, Buffer.from(JSON.stringify(msg), 'utf8'));
}

/**
 * Encode an engine→core control message. The real engine does this in Rust;
 * this exists so fake engines in tests emit byte-identical traffic.
 */
export function encodeEngineControl(msg: EngineToCoreControl): Buffer {
  return encodeMessage(MSG_CONTROL, Buffer.from(JSON.stringify(msg), 'utf8'));
}

/** Encode one playback chunk (type 0x03): identity + raw bytes. */
export function encodePlayChunk(play: PlayIdentity, audio: Buffer): Buffer {
  const payload = Buffer.allocUnsafe(12 + audio.length);
  payload.writeUInt32LE(play.id, 0);
  payload.writeBigUInt64LE(BigInt(play.generation), 4);
  audio.copy(payload, 12);
  return encodeMessage(MSG_PLAY_CHUNK, payload);
}

/**
 * Encode a mic frame (type 0x02). Engine→core direction — used by test
 * fakes; `pcm` must be exactly {@link FRAME_BYTES} of 24 kHz mono s16le.
 */
export function encodeMicFrame(pcm: Buffer): Buffer {
  if (pcm.length !== FRAME_BYTES) {
    throw new Error(`mic frames are ${FRAME_BYTES} bytes, got ${pcm.length}`);
  }
  return encodeMessage(MSG_FRAME, pcm);
}

// --- decoding ---------------------------------------------------------------

/** One raw wire frame: the type byte plus its payload. */
export interface WireFrame {
  /** Message type byte (MSG_CONTROL / MSG_FRAME / MSG_PLAY_CHUNK). */
  type: number;
  /** Payload bytes after the type byte (already length-delimited). */
  payload: Buffer;
}

/**
 * Incremental splitter for the length-prefixed stream. Feed it stdout
 * chunks as they arrive (they split anywhere, even inside the length
 * prefix); it returns every completed frame. Throws on a corrupt stream
 * (zero/oversized length) — the caller should treat that as a dead engine.
 */
export class WireFrameDecoder {
  private buf: Buffer = Buffer.alloc(0);

  /** Absorb one chunk, return all frames it completed (possibly none). */
  push(chunk: Buffer): WireFrame[] {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    const frames: WireFrame[] = [];
    while (this.buf.length >= 4) {
      const len = this.buf.readUInt32LE(0);
      if (len === 0 || len > MAX_MSG_LEN) {
        throw new Error(`corrupt engine stream: message length ${len}`);
      }
      if (this.buf.length < 4 + len) break;
      frames.push({
        type: this.buf.readUInt8(4),
        // subarray is only a view into the shared receive buffer; Buffer.from
        // copies it out so long-lived frames don't pin the whole buffer.
        payload: Buffer.from(this.buf.subarray(5, 4 + len)),
      });
      this.buf = this.buf.subarray(4 + len);
    }
    return frames;
  }
}

/** A fully decoded engine→core message. */
export type EngineMessage =
  | { kind: 'control'; msg: EngineToCoreControl }
  | { kind: 'frame'; pcm: Buffer }
  | { kind: 'malformed'; detail: string };

/**
 * Decode one raw engine→core frame into a typed message. Never throws:
 * unknown or malformed traffic becomes `{kind:'malformed'}` so one bad
 * message cannot take down the audio loop.
 */
export function decodeEngineMessage(frame: WireFrame): EngineMessage {
  if (frame.type === MSG_FRAME) {
    if (frame.payload.length !== FRAME_BYTES) {
      return { kind: 'malformed', detail: `frame payload ${frame.payload.length} bytes` };
    }
    return { kind: 'frame', pcm: frame.payload };
  }
  if (frame.type === MSG_CONTROL) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(frame.payload.toString('utf8'));
    } catch (e) {
      return { kind: 'malformed', detail: `control is not JSON: ${String(e)}` };
    }
    const msg = parseEngineControl(parsed);
    if (msg === null) {
      return {
        kind: 'malformed',
        detail: `unrecognized control: ${frame.payload.toString('utf8')}`,
      };
    }
    return { kind: 'control', msg };
  }
  return { kind: 'malformed', detail: `unexpected message type 0x${frame.type.toString(16)}` };
}

/**
 * Validate an arbitrary JSON value as an engine→core control message.
 * Returns null if it isn't one. This is the runtime type gate at the
 * protocol seam — nothing unvalidated flows past here (no `any`).
 */
export function parseEngineControl(value: unknown): EngineToCoreControl | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  switch (v.t) {
    case 'ready':
      if (
        typeof v.v === 'number' &&
        (v.aec === 'webrtc' || v.aec === 'speex' || v.aec === 'none')
      ) {
        return { t: 'ready', v: v.v, aec: v.aec };
      }
      return null;
    case 'played':
      return isPlayIdentity(v) ? { t: 'played', ...v } : null;
    case 'devices':
      return typeof v.input === 'string' && typeof v.output === 'string'
        ? { t: 'devices', input: v.input, output: v.output }
        : null;
    case 'error':
      if (typeof v.message !== 'string') return null;
      if (v.id === undefined && v.generation === undefined) return { t: 'error', message: v.message };
      return isPlayIdentity(v) ? { t: 'error', message: v.message, ...v } : null;
    case 'metrics': {
      const metrics: { t: 'metrics' } & EngineMetrics = { t: 'metrics' };
      // Copy only the numeric fields we know; extra fields are future
      // extensions and deliberately dropped rather than trusted.
      for (const key of [
        'frames_captured',
        'ring_ms',
        'input_overruns',
        'output_underruns',
        'outbound_drops',
      ] as const) {
        if (typeof v[key] === 'number') metrics[key] = v[key];
      }
      return metrics;
    }
    case 'event':
      if (v.kind === 'speech_start' || v.kind === 'speech_end' || v.kind === 'turn_end') {
        const ev: EngineToCoreControl = { t: 'event', kind: v.kind };
        if (typeof v.confidence === 'number') ev.confidence = v.confidence;
        for (const key of ['mic_rms', 'far_rms', 'aec_rms', 'echo_correlation'] as const) {
          if (typeof v[key] === 'number') ev[key] = v[key];
        }
        return ev;
      }
      return null;
    default:
      return null;
  }
}

/**
 * Validate an arbitrary JSON value as a core→engine control message.
 * The engine does this in Rust; test fakes use this to assert on exactly
 * what an EngineClient wrote.
 */
export function parseCoreControl(value: unknown): CoreToEngineControl | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  switch (v.t) {
    case 'hello':
      return typeof v.v === 'number' ? { t: 'hello', v: v.v } : null;
    case 'config': {
      const patch: { t: 'config' } & EngineConfigPatch = { t: 'config' };
      if (typeof v.ship_all === 'boolean') patch.ship_all = v.ship_all;
      if (typeof v.muted === 'boolean') patch.muted = v.muted;
      if (typeof v.silero_model === 'string') patch.silero_model = v.silero_model;
      for (const key of [
        'vad_confidence',
        'vad_start_ms',
        'vad_stop_ms',
        'fallback_ms',
        'pre_speech_ms',
      ] as const) {
        if (typeof v[key] === 'number') patch[key] = v[key];
      }
      return patch;
    }
    case 'flush':
      return { t: 'flush' };
    case 'shutdown':
      return { t: 'shutdown' };
    case 'play_begin':
      return isPlayIdentity(v) && (v.format === 'pcm16k' || v.format === 'pcm24k')
        ? { t: 'play_begin', ...v, format: v.format }
        : null;
    case 'play_end':
      return isPlayIdentity(v) ? { t: 'play_end', ...v } : null;
    default:
      return null;
  }
}

/** Split a type-0x03 payload into playback identity + audio bytes. */
export function decodePlayChunk(payload: Buffer): PlayIdentity & { audio: Buffer } {
  if (payload.length < 12) throw new Error('play chunk shorter than its playback identity');
  return {
    id: payload.readUInt32LE(0),
    generation: Number(payload.readBigUInt64LE(4)),
    audio: Buffer.from(payload.subarray(12)),
  };
}

function isPlayIdentity(value: Record<string, unknown>): value is Record<string, unknown> & PlayIdentity {
  return (
    typeof value.id === 'number' &&
    Number.isSafeInteger(value.id) &&
    value.id >= 0 &&
    typeof value.generation === 'number' &&
    Number.isSafeInteger(value.generation) &&
    value.generation > 0
  );
}
