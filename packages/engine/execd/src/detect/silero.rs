//! Silero VAD — decides, 32 ms at a time, whether a human is speaking.
//!
//! What: runs the Silero VAD v5 ONNX model over the echo-cancelled 16 kHz
//! mic stream and turns its per-window speech probabilities into debounced
//! `speech_start` / `speech_end` transitions, mirroring pipecat's
//! `silero.py` + `vad_analyzer.py` hysteresis semantics.
//! Why: raw probabilities flicker word by word; the hysteresis (sustained
//! speech to start, sustained silence to stop) is what makes the events
//! stable enough to drive capture, barge-in and turn detection.
//! Data flow: `detect/mod.rs 20 ms frames → 512-sample windows → ONNX →
//! probability → hysteresis → VadTransition events`.
//!
//! Plain English: the model is a tiny neural network with a short memory.
//! We feed it sound in 32 ms slices (each prefixed with the last 4 ms of
//! the previous slice, which the model expects) and it answers "how sure am
//! I a person is talking?" from 0 to 1. A four-state switchboard sits on
//! top: quiet → starting → speaking → stopping. Only after enough
//! consecutive confident slices does it declare "speech started", and only
//! after enough quiet slices "speech ended" — so a cough or a breath
//! doesn't flip it. Every ~5 seconds of audio the model's memory is wiped —
//! waiting for a quiet moment so no word gets dented — matching the
//! reference implementation's periodic reset (its memory drifts on very
//! long streams otherwise).

use ort::session::Session;
use ort::value::Tensor;

// --- model geometry (fixed by the Silero v5 ONNX export) ----------------------

/// Samples per VAD window: 32 ms at 16 kHz. The model only accepts this.
pub const WINDOW_SAMPLES: usize = 512;

/// One VAD window in milliseconds (512 / 16 000 s).
pub const WINDOW_MS: f64 = 32.0;

/// Context samples carried from the previous window (model requirement:
/// the input tensor is context + window = 576 samples).
const CONTEXT_SAMPLES: usize = 64;

/// The model's recurrent state shape is [2, 1, 128] floats.
const STATE_LEN: usize = 2 * 128;

/// Reset the model state after this many windows of processed audio
/// (~5 s), mirroring pipecat's `_MODEL_RESET_STATES_TIME`. Deliberate
/// deviation: we count audio time (deterministic in tests/replay, unlike
/// wall clock) and defer the reset while speech is active, because wiping
/// the state mid-word dents the probabilities for a few windows.
const RESET_WINDOWS: u64 = 156;

// --- hysteresis ---------------------------------------------------------------

/// A confirmed change in voice activity, ready to become a protocol event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VadTransition {
    /// Sustained speech confirmed (after `vad_start_ms` of it).
    SpeechStart,
    /// Sustained silence confirmed (after `vad_stop_ms` of it).
    SpeechEnd,
}

/// The four debounce states, exactly pipecat's `VADState`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Quiet,
    /// Speech seen; counting windows until it is long enough to trust.
    Starting(u32),
    Speaking,
    /// Silence seen while speaking; counting windows until it sticks.
    Stopping(u32),
}

/// Silero VAD session plus the hysteresis state machine on top of it.
/// One instance per audio stream; owned by the detector thread.
pub struct SileroVad {
    session: Session,
    /// Model recurrent state, flattened [2, 1, 128].
    state: Vec<f32>,
    /// Last 64 samples of the previous window (model input prefix).
    context: [f32; CONTEXT_SAMPLES],
    /// Samples waiting until a full 512-sample window is available.
    pending: Vec<f32>,
    phase: Phase,
    /// Probability at or above this counts as a "speech" window.
    threshold: f32,
    /// Consecutive speech windows required to confirm speech_start.
    start_windows: u32,
    /// Consecutive silence windows required to confirm speech_end.
    stop_windows: u32,
    windows_since_reset: u64,
    /// Raw (un-debounced) decision of the most recent window — the turn
    /// detector's silence clock runs on this, not on the debounced phase.
    last_voiced: bool,
}

impl SileroVad {
    /// Load the ONNX model from `path` and set thresholds.
    pub fn new(path: &str, confidence: f64, start_ms: u64, stop_ms: u64) -> Result<Self, String> {
        let session = crate::detect::build_onnx_session(path, "silero VAD")?;
        let mut vad = Self {
            session,
            state: vec![0.0; STATE_LEN],
            context: [0.0; CONTEXT_SAMPLES],
            pending: Vec::with_capacity(WINDOW_SAMPLES * 2),
            phase: Phase::Quiet,
            threshold: 0.7,
            start_windows: 1,
            stop_windows: 1,
            windows_since_reset: 0,
            last_voiced: false,
        };
        vad.set_params(confidence, start_ms, stop_ms);
        Ok(vad)
    }

    /// Update thresholds at runtime (protocol `config` message). Durations
    /// convert to whole windows by rounding, exactly like the reference
    /// (120 ms → 4 windows ≈ 128 ms, 250 ms → 8 windows ≈ 256 ms).
    pub fn set_params(&mut self, confidence: f64, start_ms: u64, stop_ms: u64) {
        self.threshold = confidence as f32;
        self.start_windows = ((start_ms as f64 / WINDOW_MS).round() as u32).max(1);
        self.stop_windows = ((stop_ms as f64 / WINDOW_MS).round() as u32).max(1);
    }

    /// True while the debounced state considers the user to be speaking
    /// (including the not-yet-confirmed silence tail) — this is what holds
    /// the gated frame shipping open.
    pub fn speaking(&self) -> bool {
        matches!(self.phase, Phase::Speaking | Phase::Stopping(_))
    }

    /// Forget whether speech was under way, keeping the model's own state,
    /// so speech that continues is confirmed again and reported as a start.
    pub fn restart_debounce(&mut self) {
        self.phase = Phase::Quiet;
    }

    /// Raw voice decision of the newest processed window (no debounce).
    pub fn last_voiced(&self) -> bool {
        self.last_voiced
    }

    /// Feed one 20 ms frame; confirmed transitions are appended to `out`.
    /// Windows are 32 ms, so a frame completes at most one window (any
    /// remainder waits inside for the next frame). Errors mean the ONNX
    /// runtime failed — not recoverable by retrying the same input.
    pub fn push_frame(&mut self, pcm: &[i16], out: &mut Vec<VadTransition>) -> Result<(), String> {
        self.pending.extend(pcm.iter().map(|s| *s as f32 / 32768.0));
        while self.pending.len() >= WINDOW_SAMPLES {
            // Periodic state reset, only between windows and only while
            // quiet (see RESET_WINDOWS for why this deviates from pipecat).
            if self.windows_since_reset >= RESET_WINDOWS && self.phase == Phase::Quiet {
                self.state.fill(0.0);
                self.context.fill(0.0);
                self.windows_since_reset = 0;
            }
            let window: Vec<f32> = self.pending.drain(..WINDOW_SAMPLES).collect();
            let prob = self.infer(&window)?;
            self.windows_since_reset += 1;
            self.last_voiced = prob >= self.threshold;
            self.step_hysteresis(self.last_voiced, out);
        }
        Ok(())
    }

    /// One ONNX call: [context + window] in, probability + new state out.
    fn infer(&mut self, window: &[f32]) -> Result<f32, String> {
        let mut input = Vec::with_capacity(CONTEXT_SAMPLES + WINDOW_SAMPLES);
        input.extend_from_slice(&self.context);
        input.extend_from_slice(window);
        // Next window's context = the last 64 samples of this input.
        self.context
            .copy_from_slice(&input[input.len() - CONTEXT_SAMPLES..]);

        let input_t = Tensor::from_array(([1usize, CONTEXT_SAMPLES + WINDOW_SAMPLES], input))
            .map_err(|e| format!("silero input tensor: {e}"))?;
        let state_t = Tensor::from_array(([2usize, 1, 128], self.state.clone()))
            .map_err(|e| format!("silero state tensor: {e}"))?;
        // `sr` is a scalar int64 tensor — `()` is ort's scalar shape.
        let sr_t = Tensor::from_array(((), vec![16_000i64]))
            .map_err(|e| format!("silero sr tensor: {e}"))?;
        let outputs = self
            .session
            .run(ort::inputs![
                "input" => input_t,
                "state" => state_t,
                "sr" => sr_t,
            ])
            .map_err(|e| format!("silero inference: {e}"))?;
        // Outputs by position, like the Python reference: 0 = probability
        // [1,1], 1 = updated recurrent state [2,1,128].
        let (_, prob) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("silero output: {e}"))?;
        let (_, new_state) = outputs[1]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("silero state output: {e}"))?;
        if prob.is_empty() || new_state.len() != STATE_LEN {
            return Err("silero returned unexpected output shapes".into());
        }
        self.state.copy_from_slice(new_state);
        Ok(prob[0])
    }

    /// The debounce state machine, one window at a time. Structure mirrors
    /// pipecat's `VADAnalyzer._run_analyzer` exactly.
    fn step_hysteresis(&mut self, voiced: bool, out: &mut Vec<VadTransition>) {
        self.phase = if voiced {
            match self.phase {
                Phase::Quiet => Phase::Starting(1),
                Phase::Starting(n) => Phase::Starting(n + 1),
                Phase::Stopping(_) => Phase::Speaking, // false alarm: still talking
                p => p,
            }
        } else {
            match self.phase {
                Phase::Starting(_) => Phase::Quiet, // too short: never counted
                Phase::Speaking => Phase::Stopping(1),
                Phase::Stopping(n) => Phase::Stopping(n + 1),
                p => p,
            }
        };
        match self.phase {
            Phase::Starting(n) if n >= self.start_windows => {
                self.phase = Phase::Speaking;
                out.push(VadTransition::SpeechStart);
            }
            Phase::Stopping(n) if n >= self.stop_windows => {
                self.phase = Phase::Quiet;
                out.push(VadTransition::SpeechEnd);
            }
            _ => {}
        }
    }
}

// --- tests ----------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::detect::test_models::{load_fixture, silero_model_path};

    /// Feed the checked-in speech fixture (a speech-like burst between
    /// stretches of noise floor, validated against the Python reference
    /// when it was generated) through the real model and expect exactly one
    /// speech_start → speech_end pair with the hysteresis timing. Skips
    /// (passes with a note) when no model file is available.
    #[test]
    fn detects_a_speech_burst_with_real_model() {
        let Some(path) = silero_model_path() else {
            eprintln!("skipping: no silero_vad.onnx found (env EXEC_SILERO_MODEL or ~/.exec/models — run `exec` once to download)");
            return;
        };
        let mut vad = SileroVad::new(&path, 0.7, 120, 250).unwrap();
        let audio = load_fixture("speech_burst.wav"); // voice ≈ 1.0..1.8 s

        let mut transitions = Vec::new();
        let mut starts_at = Vec::new();
        let mut ends_at = Vec::new();
        for (fi, frame) in audio.as_chunks::<320>().0.iter().enumerate() {
            let before = transitions.len();
            vad.push_frame(frame, &mut transitions).unwrap();
            for t in &transitions[before..] {
                match t {
                    VadTransition::SpeechStart => starts_at.push(fi),
                    VadTransition::SpeechEnd => ends_at.push(fi),
                }
            }
        }
        assert_eq!(starts_at.len(), 1, "one speech_start, got {starts_at:?}");
        assert_eq!(ends_at.len(), 1, "one speech_end, got {ends_at:?}");
        // Start: voice begins ≈ frame 50, confirmed ~128 ms later.
        assert!(
            (53..=68).contains(&starts_at[0]),
            "speech_start at frame {}",
            starts_at[0]
        );
        // End: voicing decays ≈ frame 90, confirmed ~256 ms later.
        assert!(
            (95..=120).contains(&ends_at[0]),
            "speech_end at frame {}",
            ends_at[0]
        );
    }

    /// The hysteresis maths (ms → windows) matches the reference rounding.
    #[test]
    fn threshold_rounding_matches_reference() {
        let Some(path) = silero_model_path() else {
            eprintln!("skipping: no silero model available");
            return;
        };
        let vad = SileroVad::new(&path, 0.7, 120, 250).unwrap();
        assert_eq!(vad.start_windows, 4); // round(120/32) = round(3.75)
        assert_eq!(vad.stop_windows, 8); // round(250/32) = round(7.8125)
    }
}
