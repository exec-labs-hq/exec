//! Engine protocol v3 — framing codec + control message types.
//!
//! What: encodes/decodes every byte that crosses the stdin/stdout pipe
//! between the TypeScript core and this engine. The TypeScript mirror of
//! this file is `src/protocol/engine.ts`; the two must stay in lockstep.
//! Why: a single, versioned wire format is the contract that lets the core
//! and the engine evolve independently. Data flow:
//! `core stdin bytes → read_msg → parse_wire_in → engine` and
//! `engine → encode_control_out / encode_mic_frame → stdout bytes → core`.
//!
//! Wire format (little-endian): every message is
//! `[u32 len][u8 type][payload]` where `len = 1 + payload length`.
//! Type 0x01 = UTF-8 JSON control object (both directions, discriminant "t").
//! Type 0x02 = engine→core mic audio: 20 ms of 24 kHz mono s16le (960 bytes).
//! Type 0x03 = core→engine playback audio:
//! `[u32 utterance id][u64 play generation][audio bytes]`.
//!
//! Plain English: think of the pipe as a conveyor belt of parcels. Each
//! parcel starts with a 4-byte label saying how big it is, then 1 byte
//! saying what kind it is, then the contents. Small JSON notes travel as
//! kind 1, microphone sound travels engine→core as kind 2, and speaker
//! sound travels core→engine as kind 3. This file only packs and unpacks
//! parcels — it never touches audio hardware.

use serde::{Deserialize, Serialize};
use std::io::Read;

// --- protocol constants -------------------------------------------------

/// Protocol version spoken by this engine. The core's `hello` must match.
pub const PROTOCOL_VERSION: u32 = 3;

/// Internal AEC and Silero VAD PCM is 16 kHz mono signed 16-bit little-endian.
/// The engine owns conversion to/from the physical devices and the 24 kHz
/// realtime-provider uplink.
pub const SAMPLE_RATE: u32 = 16_000;

/// Engine-to-core microphone frames are PCM16 at the realtime provider's
/// required 24 kHz rate. Keeping this distinct from [`SAMPLE_RATE`] prevents
/// an internal VAD detail from silently changing the provider wire contract.
pub const UPLINK_SAMPLE_RATE: u32 = 24_000;

/// One internal detector frame is 20 ms: 320 samples at 16 kHz.
pub const FRAME_SAMPLES: usize = 320;

/// Samples in one exported 20 ms 24 kHz mic frame.
pub const UPLINK_FRAME_SAMPLES: usize = 480;

/// Byte length of one exported mic frame payload (type 0x02).
pub const FRAME_BYTES: usize = UPLINK_FRAME_SAMPLES * 2;

/// Message type byte: JSON control object (both directions).
pub const MSG_CONTROL: u8 = 0x01;

/// Message type byte: engine→core mic audio frame.
pub const MSG_FRAME: u8 = 0x02;

/// Message type byte: core→engine playback audio chunk.
pub const MSG_PLAY_CHUNK: u8 = 0x03;

/// Upper bound on a single message length. Anything larger means the
/// stream is corrupt (or hostile); we error out instead of allocating it.
pub const MAX_MSG_LEN: u32 = 16 * 1024 * 1024;

// --- control messages: core → engine ------------------------------------

/// Encoding of one utterance's playback audio, declared in `play_begin`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PlayFormat {
    /// Raw 16 kHz mono s16le PCM — passed straight to the output ring.
    #[serde(rename = "pcm16k")]
    Pcm16k,
    /// Raw 24 kHz mono s16le PCM — resampled to the wire rate before playback.
    /// This is the realtime speech-to-speech downlink format (feature
    /// 2026-07-27): the model emits 24 kHz PCM, exec-audiod owns the resample.
    #[serde(rename = "pcm24k")]
    Pcm24k,
}

/// Identifies one playback lifecycle. `id` is caller supplied and may be
/// reused; `generation` is allocated by Core for every play and fences delayed
/// cancellation or terminal output from a previous use of that numeric id.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct PlayIdentity {
    /// Caller-visible utterance id.
    pub id: u32,
    /// Core-assigned, never-reused generation for this engine client.
    pub generation: u64,
}

#[cfg(test)]
impl From<u32> for PlayIdentity {
    fn from(id: u32) -> Self {
        Self { id, generation: 1 }
    }
}

#[cfg(test)]
impl PartialEq<u32> for PlayIdentity {
    fn eq(&self, id: &u32) -> bool {
        self.id == *id
    }
}

/// Partial runtime configuration sent by the core. Every field is optional:
/// a `config` message only overwrites the keys it carries. Unknown keys are
/// ignored so newer cores can talk to older engines.
///
/// The perception keys are acted on by the detector thread (src/detect);
/// defaults live in `detect::DetectConfig` and apply until a patch arrives.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ConfigPatch {
    /// Ship every mic frame to the core (default true). When false,
    /// shipping is gated: speech_start minus a pre-roll through speech_end
    /// plus a short tail (requires a loaded Silero model).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ship_all: Option<bool>,
    /// Hard privacy stop at the engine boundary. When true, no microphone
    /// frame or perception event leaves exec-audiod. The only exceptions are
    /// the person's opt-in listeners, which report that something was heard
    /// and never audio: `speech_start` under `watch_speech`, and `wake`
    /// under `wake_listen`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub muted: Option<bool>,
    /// While muted, still report `speech_start` and nothing else (default
    /// false): no audio leaves, only the fact that someone is talking, so the
    /// core can tell a person who keeps talking that they are not heard.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub watch_speech: Option<bool>,
    /// While muted, listen for the wake phrase and report `wake` and nothing else: no audio
    /// leaves, only the fact that the phrase was heard (default false).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wake_listen: Option<bool>,
    /// Directory holding the wake phrase models. Without it nothing is listened for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wake_model_dir: Option<String>,
    /// Filesystem path to the Silero VAD ONNX model. Without it the engine
    /// emits no perception events and ships all frames.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub silero_model: Option<String>,
    /// Silero speech probability threshold, 0..1 (default 0.7).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vad_confidence: Option<f64>,
    /// Sustained speech needed to fire `speech_start`, in ms (default 120).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vad_start_ms: Option<u64>,
    /// Sustained silence needed to fire `speech_end`, in ms (default 250).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vad_stop_ms: Option<u64>,
    /// Sustained silence after confirmed speech that forces `turn_end`, in ms.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_ms: Option<u64>,
    /// Audio to keep from before `speech_start`, in ms (default 500).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pre_speech_ms: Option<u64>,
}

impl ConfigPatch {
    /// Overlay another patch on top of this one: keys present in `other`
    /// win, keys absent keep their current value. This is how repeated
    /// `config` messages accumulate into one effective configuration.
    pub fn apply(&mut self, other: &ConfigPatch) {
        macro_rules! merge {
            ($($field:ident),*) => {
                $(if other.$field.is_some() { self.$field = other.$field.clone(); })*
            };
        }
        merge!(
            ship_all,
            muted,
            watch_speech,
            wake_listen,
            wake_model_dir,
            silero_model,
            vad_confidence,
            vad_start_ms,
            vad_stop_ms,
            fallback_ms,
            pre_speech_ms
        );
    }
}

/// Every JSON control message the core may send us. The `t` field in the
/// JSON picks the variant (serde's tag), e.g. `{"t":"hello","v":1}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ControlIn {
    /// First message of the session; `v` must equal [`PROTOCOL_VERSION`].
    Hello {
        /// Protocol version the core speaks.
        v: u32,
    },
    /// Partial config update; unknown keys inside are ignored.
    Config(ConfigPatch),
    /// Barge-in: instantly drop the output ring, any in-progress decode and
    /// all queued play audio. Killed utterances never get a `played` reply.
    Flush,
    /// Clean exit request; the engine flushes and terminates.
    Shutdown,
    /// Announces a new utterance: audio chunks with this identity follow as
    /// type 0x03 messages, encoded per `format`.
    PlayBegin {
        /// Identity echoed by every terminal result.
        #[serde(flatten)]
        play: PlayIdentity,
        /// Audio encoding of the chunks that follow.
        format: PlayFormat,
    },
    /// Marks the end of an utterance's chunks (its audio may still be
    /// playing out of the speaker at this point).
    PlayEnd {
        /// Identity from the matching `play_begin`.
        #[serde(flatten)]
        play: PlayIdentity,
    },
}

// --- control messages: engine → core ------------------------------------

/// Which echo-cancellation backend the engine was built with, reported in
/// `ready` so the core knows what quality to expect.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AecKind {
    /// WebRTC AEC3 + noise suppression + AGC (the intended backend).
    Webrtc,
    /// SpeexDSP echo canceller (weaker fallback; not currently compiled).
    Speex,
    /// No echo cancellation — mic frames may contain the engine's own
    /// playback. Only happens when built with AEC disabled.
    None,
}

/// Perception event kinds, emitted by the detector thread (src/detect)
/// whenever Silero VAD is configured.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventKind {
    /// Voice activity started (Silero VAD, debounced by `vad_start_ms`).
    SpeechStart,
    /// Voice activity stopped (debounced by `vad_stop_ms`).
    SpeechEnd,
    /// The local silence fallback closed the turn. Realtime providers may
    /// also do their own server-side endpointing outside this protocol.
    TurnEnd,
    /// The wake phrase was heard while muted and `wake_listen` is on.
    Wake,
    /// The wake phrase models could not load or run, so no `wake` will ever come.
    WakeFailed,
}

/// Periodic engine health counters. Extensible: the core must tolerate
/// extra fields appearing here in future versions.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct Metrics {
    /// Total 20 ms mic frames captured since startup (with gated shipping,
    /// captured ≥ shipped).
    pub frames_captured: u64,
    /// Milliseconds of decoded audio currently queued in the output ring.
    pub ring_ms: u64,
    /// Mic samples dropped because the core-side pipeline stalled.
    pub input_overruns: u64,
    /// Speaker samples zero-filled because playback data arrived late.
    pub output_underruns: u64,
    /// Protocol messages dropped by bounded stdout queues.
    #[serde(default)]
    pub outbound_drops: u64,
}

/// Acoustic measurements for the 20 ms frame that produced a perception
/// event. These are computed in the capture pump while both the mic samples
/// and playback render reference are available, then attached to detector
/// events so the core can make echo-safe barge-in decisions.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct EchoMetrics {
    /// Raw microphone RMS before AEC, normalized 0..1.
    pub mic_rms: f64,
    /// Far-end/playback reference RMS, normalized 0..1.
    pub far_rms: f64,
    /// Echo-cancelled microphone RMS after AEC, normalized 0..1.
    pub aec_rms: f64,
    /// Absolute normalized correlation between raw mic and far reference.
    /// Higher means the mic frame looks like speaker leakage.
    pub echo_correlation: f64,
}

/// Every JSON control message the engine may send to the core.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ControlOut {
    /// Handshake reply to `hello`; also announces the AEC backend in use.
    Ready {
        /// Protocol version the engine speaks (always [`PROTOCOL_VERSION`]).
        v: u32,
        /// Echo-cancellation backend compiled into this binary.
        aec: AecKind,
    },
    /// The final sample of a fully retained utterance left the ring for the
    /// device. Never sent for utterances killed by `flush` or truncated by
    /// output-ring capacity.
    Played {
        /// Identity from the matching `play_begin`.
        #[serde(flatten)]
        play: PlayIdentity,
    },
    /// Names of the audio devices actually opened, sent after `ready`.
    Devices {
        /// Capture (microphone) device name.
        input: String,
        /// Playback (speaker) device name.
        output: String,
    },
    /// Something went wrong; `message` is human-readable. The engine keeps
    /// running when the error is recoverable and exits when it is not. An
    /// A play identity makes this a terminal playback failure; its absence
    /// preserves an engine-wide advisory error.
    Error {
        /// Human-readable description of the failure.
        message: String,
        /// Playback identity when this is terminal. Both fields are omitted
        /// together for a generic advisory error.
        #[serde(flatten, skip_serializing_if = "Option::is_none")]
        play: Option<PlayIdentity>,
    },
    /// Periodic health counters (roughly every 5 s while capturing).
    Metrics(Metrics),
    /// Perception event from the detector thread (src/detect).
    Event {
        /// What was perceived.
        kind: EventKind,
        /// Detector confidence 0..1 where the detector provides one
        /// (semantic turn ends only).
        #[serde(skip_serializing_if = "Option::is_none")]
        confidence: Option<f64>,
        /// Optional acoustic metrics for the frame that produced the event.
        /// Present for live capture events; absent in replay/tests that do
        /// not have a playback reference.
        #[serde(flatten, skip_serializing_if = "Option::is_none")]
        echo: Option<EchoMetrics>,
    },
}

// --- framing: bytes ↔ messages -------------------------------------------

/// A fully parsed inbound message (core → engine).
#[derive(Debug, Clone, PartialEq)]
pub enum WireIn {
    /// A JSON control message.
    Control(ControlIn),
    /// A playback audio chunk for utterance `id`, encoded per its
    /// `play_begin` format.
    PlayChunk {
        /// Identity the chunk belongs to.
        play: PlayIdentity,
        /// Encoded PCM audio bytes per `play_begin`.
        audio: Vec<u8>,
    },
}

/// Frame raw payload bytes into one wire message: `[len][type][payload]`.
/// This is the single place the length prefix is computed.
pub fn encode_msg(msg_type: u8, payload: &[u8]) -> Vec<u8> {
    let len = 1 + payload.len() as u32;
    let mut out = Vec::with_capacity(5 + payload.len());
    out.extend_from_slice(&len.to_le_bytes());
    out.push(msg_type);
    out.extend_from_slice(payload);
    out
}

/// Encode an engine→core control message as a complete framed wire message.
pub fn encode_control_out(msg: &ControlOut) -> Vec<u8> {
    // serde_json can only fail on non-string map keys / broken Serialize
    // impls; our types cannot produce either, so this cannot panic in practice.
    let json = serde_json::to_vec(msg).expect("ControlOut serializes");
    encode_msg(MSG_CONTROL, &json)
}

/// Encode one 20 ms echo-cancelled 24 kHz mic frame (type 0x02) ready for stdout.
/// `pcm` must be exactly [`FRAME_BYTES`] of PCM16 mono audio.
pub fn encode_mic_frame(pcm: &[u8]) -> Vec<u8> {
    debug_assert_eq!(pcm.len(), FRAME_BYTES, "mic frames are always 20 ms");
    encode_msg(MSG_FRAME, pcm)
}

/// Read one framed message from `r`. Returns `Ok(None)` on a clean EOF at
/// a message boundary (the core closed our stdin — treated as shutdown).
/// Mid-message EOF or an oversized length is an error: the stream is broken.
pub fn read_msg<R: Read>(r: &mut R) -> std::io::Result<Option<(u8, Vec<u8>)>> {
    let mut len_buf = [0u8; 4];
    // Hand-rolled first-byte read so EOF *between* messages is clean (None)
    // while EOF *inside* a message stays an error.
    let mut got = 0;
    while got < 4 {
        match r.read(&mut len_buf[got..])? {
            0 if got == 0 => return Ok(None),
            0 => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "EOF inside message length prefix",
                ))
            }
            n => got += n,
        }
    }
    let len = u32::from_le_bytes(len_buf);
    if len == 0 || len > MAX_MSG_LEN {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("invalid message length {len}"),
        ));
    }
    let mut body = vec![0u8; len as usize];
    r.read_exact(&mut body)?;
    let msg_type = body[0];
    body.remove(0); // body is now just the payload
    Ok(Some((msg_type, body)))
}

/// Turn one raw inbound `(type, payload)` into a typed [`WireIn`].
/// Errors are descriptive strings meant to be sent back as `error` control
/// messages — a malformed message must not crash the engine.
pub fn parse_wire_in(msg_type: u8, payload: &[u8]) -> Result<WireIn, String> {
    match msg_type {
        MSG_CONTROL => {
            let msg: ControlIn =
                serde_json::from_slice(payload).map_err(|e| format!("bad control JSON: {e}"))?;
            Ok(WireIn::Control(msg))
        }
        MSG_PLAY_CHUNK => {
            if payload.len() < 12 {
                return Err("play chunk shorter than its playback identity".into());
            }
            let id = u32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]);
            let generation_bytes: [u8; 8] = payload[4..12]
                .try_into()
                .map_err(|_| "play chunk generation has invalid length")?;
            let generation = u64::from_le_bytes(generation_bytes);
            Ok(WireIn::PlayChunk {
                play: PlayIdentity { id, generation },
                audio: payload[12..].to_vec(),
            })
        }
        other => Err(format!("unknown message type 0x{other:02x}")),
    }
}

// --- tests ----------------------------------------------------------------

#[cfg(test)]
#[path = "protocol_tests.rs"]
mod tests;
