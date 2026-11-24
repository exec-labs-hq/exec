//! Perception - exec-audiod's ears' judgement (PLAN.md Phase 5).
//!
//! What: the detector pipeline that watches the echo-cancelled 16 kHz mic
//! stream and tells the core what it hears: `speech_start`, `speech_end`
//! and `turn_end{confidence}` protocol events, plus the frames themselves
//! (all of them, or — when `ship_all` is off — only speech with a lead-in
//! and tail). Submodule: `silero` (voice detection).
//! Why: this replaces the deleted Python sidecar (`turn-detector/`) and the
//! core's RMS heuristics — one turn authority, in the engine, on the clean
//! signal. Data flow: `duplex.rs capture pump → frame channel → detector
//! thread → Detector::process_frame → events/frames → stdout writer`.
//!
//! Plain English: one worker thread sits between the microphone pump and
//! the mailbox to the core. Every 20 ms parcel of sound goes through two
//! judge: a voice detector ("is someone talking?"). Verdicts leave as small
//! notes; the sound itself is forwarded either always (default) or - in gated
//! mode - only around speech, including a short memory of what came just before
//! it so the first word isn't clipped. Configuration notes (model file paths,
//! all the timing knobs) arrive on a side channel and take effect immediately.
//! If a model file is missing or broken while gated capture is requested, the
//! worker says so once and keeps the gate closed. Privacy wins over a degraded
//! always-on microphone path.

pub mod silero;
mod wake;
mod wake_debug;
mod wake_model;
mod watch;

use crate::output::Outbox;
use crate::protocol::{
    encode_control_out, encode_mic_frame, ConfigPatch, ControlOut, EchoMetrics, EventKind,
};
use crate::resample::UplinkResampler;
use silero::{SileroVad, VadTransition};
use std::collections::VecDeque;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::Duration;

// --- configuration -------------------------------------------------------------

/// Effective detector settings: protocol `config` patches merged over these
/// defaults. Defaults follow the task/pipecat reference values.
#[derive(Debug, Clone)]
pub struct DetectConfig {
    /// Ship every frame to the core (true) or gate shipping around speech.
    pub ship_all: bool,
    /// Hard privacy stop. Muted capture does not leave this detector; only the opt-in
    /// `watch_speech` and `wake_listen` listeners report (events, never audio).
    pub muted: bool,
    /// While muted, report `speech_start` only (see `watch.rs`).
    pub watch_speech: bool,
    /// While muted, listen for the wake phrase and report `wake` (never audio).
    pub wake_listen: bool,
    /// Directory holding the wake phrase models (see `wake_model.rs`).
    pub wake_model_dir: Option<String>,
    /// Path to the Silero VAD ONNX model; no path = no perception at all.
    pub silero_model: Option<String>,
    /// Silero probability at/above which a window counts as speech.
    pub vad_confidence: f64,
    /// Sustained speech required to confirm `speech_start`.
    pub vad_start_ms: u64,
    /// Sustained silence required to confirm `speech_end`.
    pub vad_stop_ms: u64,
    /// Sustained silence after speech that forces a local `turn_end`.
    pub fallback_ms: u64,
    /// Audio kept from before speech (gated shipping lead-in, and part of
    /// the segment the turn model sees).
    pub pre_speech_ms: u64,
}

impl Default for DetectConfig {
    fn default() -> Self {
        Self {
            ship_all: true,
            muted: false,
            watch_speech: false,
            wake_listen: false,
            wake_model_dir: None,
            silero_model: None,
            vad_confidence: 0.7,
            vad_start_ms: 120,
            vad_stop_ms: 250,
            fallback_ms: 2000,
            pre_speech_ms: 500,
        }
    }
}

impl DetectConfig {
    /// Overlay a protocol config patch: present keys win, absent keys keep
    /// their current value (same merge rule as `ConfigPatch::apply`).
    pub fn apply(&mut self, patch: &ConfigPatch) {
        if let Some(v) = patch.ship_all {
            self.ship_all = v;
        }
        if let Some(v) = patch.muted {
            self.muted = v;
        }
        if let Some(v) = patch.watch_speech {
            self.watch_speech = v;
        }
        if let Some(v) = patch.wake_listen {
            self.wake_listen = v;
        }
        if let Some(v) = &patch.wake_model_dir {
            self.wake_model_dir = Some(v.clone());
        }
        if let Some(v) = &patch.silero_model {
            self.silero_model = Some(v.clone());
        }
        if let Some(v) = patch.vad_confidence {
            self.vad_confidence = v;
        }
        if let Some(v) = patch.vad_start_ms {
            self.vad_start_ms = v;
        }
        if let Some(v) = patch.vad_stop_ms {
            self.vad_stop_ms = v;
        }
        if let Some(v) = patch.fallback_ms {
            self.fallback_ms = v;
        }
        if let Some(v) = patch.pre_speech_ms {
            self.pre_speech_ms = v;
        }
    }
}

/// Model file locations for modes with no config channel (`--replay`):
/// environment variables first, then the standard `~/.exec/models` cache
/// that `src/audio/models.ts` maintains.
pub struct ModelPaths {
    /// Silero VAD model path, if one was found.
    pub silero: Option<String>,
}

/// One 20 ms AEC-cleaned frame plus optional native echo metrics from the
/// capture pump. Replay paths use the `From<Vec<i16>>` fallback with no
/// playback reference, keeping fixture behavior stable.
#[derive(Debug, Clone)]
pub struct CaptureFrame {
    pub pcm: Vec<i16>,
    pub echo: Option<EchoMetrics>,
}

impl From<Vec<i16>> for CaptureFrame {
    fn from(pcm: Vec<i16>) -> Self {
        Self { pcm, echo: None }
    }
}

/// Resolve model paths from `EXEC_SILERO_MODEL`, falling back to
/// `~/.exec/models/<name>` when that file exists.
pub fn model_paths_from_env() -> ModelPaths {
    let find = |env_key: &str, cache_name: &str| -> Option<String> {
        if let Ok(p) = std::env::var(env_key) {
            if !p.is_empty() {
                return Some(p);
            }
        }
        let home = std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .ok()?;
        let p = std::path::Path::new(&home)
            .join(".exec")
            .join("models")
            .join(cache_name);
        p.exists().then(|| p.to_string_lossy().into_owned())
    };
    ModelPaths {
        silero: find("EXEC_SILERO_MODEL", "silero_vad.onnx"),
    }
}

/// Open an ONNX model with the session settings both detectors share:
/// single-threaded inference (tiny models; extra threads only add latency
/// jitter next to the real-time pumps). `what` names the model in errors.
pub(crate) fn build_onnx_session(path: &str, what: &str) -> Result<ort::session::Session, String> {
    let build = || -> Result<ort::session::Session, ort::Error> {
        ort::session::Session::builder()?
            .with_intra_threads(1)?
            .with_inter_threads(1)?
            .commit_from_file(path)
    };
    build().map_err(|e| format!("load {what} model {path}: {e}"))
}

// --- detector ------------------------------------------------------------------

/// Everything the detector can produce for one input, in emit order.
#[derive(Debug)]
pub enum DetectOut {
    /// One 20 ms mic frame to ship (960 bytes of 24 kHz mono s16le).
    Frame(Vec<u8>),
    /// A perception event for the core.
    Event {
        /// speech_start / speech_end / turn_end.
        kind: EventKind,
        /// Model confidence for semantic turn ends; None otherwise.
        confidence: Option<f64>,
        /// Acoustic metrics for the frame that produced this event.
        echo: Option<EchoMetrics>,
    },
    /// A problem worth telling the core about (model load/inference failure).
    Error(String),
}

/// Minimal local fallback for paths that still rely on an engine-emitted
/// `turn_end` when server-side endpointing is unavailable.
#[derive(Debug)]
struct TurnTracker {
    in_turn: bool,
    silence_ms: u64,
    fallback_ms: u64,
}

impl TurnTracker {
    fn new(fallback_ms: u64) -> Self {
        Self {
            in_turn: false,
            silence_ms: 0,
            fallback_ms,
        }
    }

    fn set_fallback_ms(&mut self, fallback_ms: u64) {
        self.fallback_ms = fallback_ms;
    }

    fn on_speech_start(&mut self) {
        self.in_turn = true;
        self.silence_ms = 0;
    }

    fn push_frame(&mut self, voiced: bool) -> bool {
        if !self.in_turn {
            return false;
        }
        if voiced {
            self.silence_ms = 0;
            return false;
        }
        self.silence_ms = self.silence_ms.saturating_add(20);
        if self.silence_ms < self.fallback_ms {
            return false;
        }
        self.in_turn = false;
        self.silence_ms = 0;
        true
    }
}

/// The synchronous perception pipeline. Push 20 ms frames in, collect
/// frames/events/errors out. Used by the live detector thread and driven
/// directly by `--replay` (same code path, no thread).
pub struct Detector {
    cfg: DetectConfig,
    /// None until a Silero model loads (and again if inference ever fails).
    vad: Option<SileroVad>,
    turn: TurnTracker,
    /// Unshipped recent frames while the gate is closed — becomes the
    /// lead-in that ships the moment speech is confirmed.
    preroll: VecDeque<Vec<u8>>,
    /// Frames still to ship after `speech_end` (the gate's closing tail).
    tail_frames_left: u32,
    /// The "gating without a VAD" warning is sent once, not per frame.
    gate_warned: bool,
    uplink_resampler: UplinkResampler,
    /// The wake phrase spotter; exists only while `wake_listen` is on and its models loaded.
    wake: Option<wake::WakeSpotter>,
    /// The model directory last tried, so a broken one is reported once, not on every config.
    wake_attempted: Option<Option<String>>,
}

impl Detector {
    /// Build from a config, loading any models it names. Model load
    /// problems land in `outs` as errors; the detector still works
    /// (degraded) without them.
    pub fn new(cfg: DetectConfig, outs: &mut Vec<DetectOut>) -> Self {
        let mut det = Self {
            turn: TurnTracker::new(cfg.fallback_ms),
            cfg: DetectConfig {
                // Start with no models; the apply_config() call below loads
                // them, so new() and runtime patches share one loading path.
                silero_model: None,
                ..cfg.clone()
            },
            vad: None,
            preroll: VecDeque::new(),
            tail_frames_left: 0,
            gate_warned: false,
            uplink_resampler: UplinkResampler::new(),
            wake: None,
            wake_attempted: None,
        };
        let patch = ConfigPatch {
            silero_model: cfg.silero_model,
            ..Default::default()
        };
        det.apply_config(&patch, outs);
        det
    }

    /// Apply a runtime config patch: thresholds propagate immediately,
    /// changed model paths (re)load. Emits errors for unloadable models.
    pub fn apply_config(&mut self, patch: &ConfigPatch, outs: &mut Vec<DetectOut>) {
        let old_silero = self.cfg.silero_model.clone();
        let old_muted = self.cfg.muted;
        let old_watch = self.cfg.watch_speech;
        let was_listening = self.cfg.muted && self.cfg.wake_listen;
        self.cfg.apply(patch);

        if let Some(vad) = &mut self.vad {
            vad.set_params(
                self.cfg.vad_confidence,
                self.cfg.vad_start_ms,
                self.cfg.vad_stop_ms,
            );
        }
        self.turn.set_fallback_ms(self.cfg.fallback_ms);

        if self.cfg.silero_model != old_silero {
            if let Some(path) = self.cfg.silero_model.clone() {
                match SileroVad::new(
                    &path,
                    self.cfg.vad_confidence,
                    self.cfg.vad_start_ms,
                    self.cfg.vad_stop_ms,
                ) {
                    Ok(vad) => self.vad = Some(vad),
                    Err(e) => outs.push(DetectOut::Error(e)),
                }
            }
        }
        if self.cfg.ship_all {
            // Gating just turned off (or was never on): pre-roll memory is
            // stale the moment everything ships anyway.
            self.preroll.clear();
            self.tail_frames_left = 0;
        }
        if self.cfg.muted {
            self.preroll.clear();
            self.tail_frames_left = 0;
            self.turn = TurnTracker::new(self.cfg.fallback_ms);
        }
        if self.cfg.muted != old_muted {
            self.uplink_resampler.reset();
        }
        // What the detector hears changed, so talking that is already under
        // way must be confirmed afresh to be reported as `speech_start`.
        if self.cfg.muted != old_muted || self.cfg.watch_speech != old_watch {
            if let Some(vad) = &mut self.vad {
                vad.restart_debounce();
            }
        }
        self.sync_wake(was_listening, outs);
    }

    /// Process one 20 ms frame (320 s16 samples). Appends, in order: VAD
    /// events, turn events, then the shipping decision for this frame
    /// (which at `speech_start` includes the whole pre-roll, oldest first).
    pub fn process_frame(&mut self, frame: &CaptureFrame, outs: &mut Vec<DetectOut>) {
        if self.cfg.muted {
            if self.cfg.watch_speech {
                self.watch_frame(frame, outs);
            }
            if self.cfg.wake_listen {
                self.wake_frame(frame, outs);
            }
            return;
        }
        let pcm = frame.pcm.as_slice();
        // 1. Voice activity. An inference failure disables the VAD for the
        //    session (it will not heal by retrying) — frames keep flowing.
        let mut transitions: Vec<VadTransition> = Vec::new();
        if let Some(vad) = &mut self.vad {
            if let Err(e) = vad.push_frame(pcm, &mut transitions) {
                outs.push(DetectOut::Error(format!("VAD disabled: {e}")));
                self.vad = None;
                transitions.clear();
            }
        }
        let voiced = self.vad.as_ref().is_some_and(|v| v.last_voiced());

        // 2. Confirmed VAD transitions become events and drive the gate.
        for t in &transitions {
            match t {
                VadTransition::SpeechStart => {
                    outs.push(DetectOut::Event {
                        kind: EventKind::SpeechStart,
                        confidence: None,
                        echo: frame.echo,
                    });
                    self.turn.on_speech_start();
                    self.tail_frames_left = 0;
                    if !self.cfg.ship_all {
                        // Gate opens: ship the lead-in first so the core
                        // hears the syllables from before confirmation.
                        for frame in self.preroll.drain(..) {
                            outs.push(DetectOut::Frame(frame));
                        }
                    }
                }
                VadTransition::SpeechEnd => {
                    outs.push(DetectOut::Event {
                        kind: EventKind::SpeechEnd,
                        confidence: None,
                        echo: frame.echo,
                    });
                    // Gate stays open a tail's worth past the event so a
                    // trailing soft consonant is not cut off mid-frame.
                    self.tail_frames_left = self.cfg.vad_stop_ms.div_ceil(20) as u32;
                }
            }
        }

        // 3. Realtime models own endpointing. The engine still emits a local
        //    fallback turn_end in replay and degraded paths so callers do not
        //    wait forever when server-side endpointing is unavailable.
        if self.turn.push_frame(voiced) {
            outs.push(DetectOut::Event {
                kind: EventKind::TurnEnd,
                confidence: None,
                echo: frame.echo,
            });
        }

        // 4. Ship or hold this frame.
        let bytes = self.uplink_resampler.process_frame(pcm);
        let Some(bytes) = bytes else {
            return;
        };
        if self.cfg.ship_all {
            outs.push(DetectOut::Frame(bytes));
        } else if self.vad.is_none() {
            // A requested privacy gate must never fail open. Surface one
            // recoverable error and keep all audio on-device until Silero is
            // available again.
            if !self.gate_warned {
                self.gate_warned = true;
                outs.push(DetectOut::Error(
                    "ship_all=false requires a loaded Silero model; microphone audio remains local"
                        .into(),
                ));
            }
        } else if self.vad.as_ref().is_some_and(|v| v.speaking()) {
            outs.push(DetectOut::Frame(bytes));
        } else if self.tail_frames_left > 0 {
            self.tail_frames_left -= 1;
            outs.push(DetectOut::Frame(bytes));
        } else {
            // Gate closed: remember the newest lead-in's worth of audio.
            self.preroll.push_back(bytes);
            let cap =
                ((self.cfg.pre_speech_ms + self.cfg.vad_start_ms).div_ceil(20) as usize).max(1);
            while self.preroll.len() > cap {
                self.preroll.pop_front();
            }
        }
    }
}

// --- live thread ---------------------------------------------------------------

/// Detector thread body for live duplex mode. Frames arrive from the
/// capture pump on `frame_rx`; config patches from the control loop on
/// `cfg_rx`; everything outbound (frames, events, errors) is encoded and
/// handed to the stdout writer via `out_tx`. Exits when the frame channel
/// disconnects (capture pump gone = engine shutting down).
pub fn run_detector(
    frame_rx: Receiver<CaptureFrame>,
    cfg_rx: Receiver<ConfigPatch>,
    out_tx: Outbox,
) {
    let mut outs: Vec<DetectOut> = Vec::new();
    let mut detector = Detector::new(DetectConfig::default(), &mut outs);
    if !send_outs(&out_tx, &mut outs) {
        return;
    }
    loop {
        // Config first so a threshold/model change applies to the very next
        // frame; try_recv keeps this non-blocking.
        while let Ok(patch) = cfg_rx.try_recv() {
            let was_muted = detector.cfg.muted;
            detector.apply_config(&patch, &mut outs);
            if !was_muted && detector.cfg.muted {
                while frame_rx.try_recv().is_ok() {}
            }
            if !send_outs(&out_tx, &mut outs) {
                return;
            }
        }
        match frame_rx.recv_timeout(Duration::from_millis(100)) {
            Ok(frame) => {
                detector.process_frame(&frame, &mut outs);
                if !send_outs(&out_tx, &mut outs) {
                    return;
                }
            }
            Err(RecvTimeoutError::Timeout) => continue, // idle: poll config again
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

/// Encode and send every queued output; false when the writer is gone.
fn send_outs(out_tx: &Outbox, outs: &mut Vec<DetectOut>) -> bool {
    for out in outs.drain(..) {
        let bytes = match out {
            DetectOut::Frame(pcm) => encode_mic_frame(&pcm),
            DetectOut::Event {
                kind,
                confidence,
                echo,
            } => encode_control_out(&ControlOut::Event {
                kind,
                confidence,
                echo,
            }),
            DetectOut::Error(message) => encode_control_out(&ControlOut::Error {
                message,
                play: None,
            }),
        };
        if out_tx.send(bytes).is_err() {
            return false;
        }
    }
    true
}

// --- test helpers ---------------------------------------------------------------

/// Model/fixture discovery for tests: real ONNX files are found via env
/// vars or the `~/.exec/models` cache (provision it with src/audio/models.ts
/// `ensureModels()`, or just run `exec` once). Tests that need a model *skip*
/// (pass with a note) when none is found, so `cargo test` stays green on
/// machines without the files.
#[cfg(test)]
pub(crate) mod test_models {
    use std::path::PathBuf;

    fn find(env_key: &str, cache_name: &str) -> Option<String> {
        if let Ok(p) = std::env::var(env_key) {
            if !p.is_empty() && std::path::Path::new(&p).exists() {
                return Some(p);
            }
        }
        let home = std::env::var("HOME").ok()?;
        let cached = PathBuf::from(home)
            .join(".exec")
            .join("models")
            .join(cache_name);
        cached
            .exists()
            .then(|| cached.to_string_lossy().into_owned())
    }

    /// Locate a Silero VAD onnx file, or None (test should skip).
    pub fn silero_model_path() -> Option<String> {
        find("EXEC_SILERO_MODEL", "silero_vad.onnx")
    }

    /// Load a 16 kHz mono s16 fixture from the engine crate's own
    /// `tests/fixtures/` as samples (fixtures live inside this crate now — see
    /// docs/ARCHITECTURE.md).
    pub fn load_fixture(name: &str) -> Vec<i16> {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name);
        let mut reader = hound::WavReader::open(&path)
            .unwrap_or_else(|e| panic!("open fixture {}: {e}", path.display()));
        let spec = reader.spec();
        assert_eq!(spec.sample_rate, 16_000, "fixtures are 16 kHz");
        assert_eq!(spec.channels, 1, "fixtures are mono");
        reader.samples::<i16>().map(|s| s.unwrap()).collect()
    }
}

// --- tests ----------------------------------------------------------------

#[cfg(test)]
#[path = "detect_tests.rs"]
mod tests;
