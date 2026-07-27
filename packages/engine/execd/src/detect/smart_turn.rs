//! Smart Turn v3 — decides whether the user is *done talking* or just pausing.
//!
//! What: buffers the mic audio around speech, and when the user has been
//! silent for `semantic_silence_ms` runs the smart-turn-v3 ONNX model over
//! the last ≤ 8 s to ask "does this sound like a finished turn?". Emits the
//! turn_end signal — the single turn authority for the whole product. Ports
//! pipecat's `base_smart_turn.py` + `local_smart_turn_v3.py` semantics.
//! Why: fixed silence timeouts either cut thoughtful speakers off or make
//! every reply feel sluggish; a semantic model ends turns at "…in the
//! current directory." fast while waiting through "so what I want is…".
//! Data flow: `detect/mod.rs frames + VAD state → buffer → (on silence)
//! features.rs → ONNX → probability → TurnEnd{confidence}`.
//!
//! Plain English: a rolling tape recorder keeps the last few seconds of
//! sound, stamped with time. When the voice detector confirms speech, the
//! recorder arms itself and remembers when the speech started (minus half a
//! second of lead-in, so the first word is never clipped). A silence
//! stopwatch runs whenever no voice is heard and resets the moment voice
//! returns. At 450 ms of silence the model listens to the tape once and
//! gives a verdict: finished (confidence attached) or not finished. If not,
//! we keep waiting — either the person talks again (stopwatch resets,
//! verdict forgotten) or the silence reaches a hard 3-second ceiling and
//! the turn is ended anyway, verdict or no verdict. After every turn end
//! the tape is wiped and the recorder disarms.

use crate::detect::features::{FeatureExtractor, N_SAMPLES};
use ort::session::Session;
use ort::value::Tensor;
use std::collections::VecDeque;

/// Completion probability the model output must *exceed* to end the turn —
/// the exact comparison pipecat's `local_smart_turn_v3.py` uses
/// (`prediction = 1 if probability > 0.5 else 0`).
pub const COMPLETION_THRESHOLD: f64 = 0.5;

/// One 20 ms frame in milliseconds — buffer timestamps advance by this.
const FRAME_MS: u64 = 20;

// --- model wrapper -------------------------------------------------------------

/// The smart-turn-v3 ONNX session plus its feature front-end. Separate from
/// the state machine so the machine is testable without an 8 MB model file.
pub struct SmartTurnModel {
    session: Session,
    extractor: FeatureExtractor,
}

impl SmartTurnModel {
    /// Load the model from `path`. It runs once per turn, ~tens of ms on
    /// CPU; predictable single-thread latency beats parallelism here.
    pub fn new(path: &str) -> Result<Self, String> {
        Ok(Self {
            session: crate::detect::build_onnx_session(path, "smart-turn")?,
            extractor: FeatureExtractor::new(),
        })
    }

    /// Probability (0..1) that `audio` (16 kHz mono f32) is a *finished*
    /// turn. Longer than 8 s keeps the newest 8 s; shorter is zero-padded at
    /// the front — both exactly as the reference's
    /// `truncate_audio_to_last_n_seconds` does.
    pub fn predict(&mut self, audio: &[f32]) -> Result<f64, String> {
        let mut fixed = vec![0f32; N_SAMPLES];
        if audio.len() >= N_SAMPLES {
            fixed.copy_from_slice(&audio[audio.len() - N_SAMPLES..]);
        } else {
            fixed[N_SAMPLES - audio.len()..].copy_from_slice(audio);
        }
        let features = self.extractor.compute(&fixed);
        let input = Tensor::from_array(([1usize, 80, 800], features))
            .map_err(|e| format!("smart-turn input tensor: {e}"))?;
        let outputs = self
            .session
            .run(ort::inputs!["input_features" => input])
            .map_err(|e| format!("smart-turn inference: {e}"))?;
        // Single output (the export names it "logits" but it is already a
        // sigmoid probability — pipecat reads it directly as one).
        let (_, prob) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("smart-turn output: {e}"))?;
        prob.first()
            .map(|p| *p as f64)
            .ok_or_else(|| "smart-turn returned an empty output".into())
    }
}

// --- turn state machine ---------------------------------------------------------

/// Why a turn ended — carried into the protocol event's confidence field.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum TurnEnd {
    /// The model judged the turn complete; payload is its probability
    /// (always > [`COMPLETION_THRESHOLD`]).
    Semantic(f64),
    /// Silence hit the hard ceiling (`fallback_ms`) without a completion
    /// verdict — also the only path when no model is loaded.
    Fallback,
}

/// What one appended frame produced. Both fields may be set at once
/// (an inference error followed by a fallback end, for example).
#[derive(Debug, Default)]
pub struct AppendOutcome {
    /// A confirmed end of the user's turn, if this frame tipped it.
    pub turn_end: Option<TurnEnd>,
    /// Human-readable inference failure to report upstream (the machine
    /// keeps running; the fallback timer still guarantees a turn end).
    pub error: Option<String>,
}

/// The end-of-turn state machine. Feed it every 20 ms frame plus the VAD's
/// raw per-window voice decision; listen for `TurnEnd`s. Owned by the
/// detector thread. Works without a model (fallback timing only).
pub struct SmartTurn {
    model: Option<SmartTurnModel>,
    /// Rolling audio tape: (start time ms, 320 samples) per frame.
    buffer: VecDeque<(u64, Vec<i16>)>,
    /// Engine time of the *next* frame, in ms since detector start.
    now_ms: u64,
    /// Armed by a confirmed speech_start; disarmed by turn end.
    speech_triggered: bool,
    /// Engine time of the speech_start event that armed us.
    speech_event_ms: u64,
    /// Consecutive non-voiced time so far (resets on any voiced window).
    silence_ms: u64,
    /// The model already judged this silence stretch (one verdict per
    /// stretch, like the reference — renewed speech clears it).
    analyzed_this_silence: bool,
    // -- config (runtime-tunable via protocol config messages) --
    pre_speech_ms: u64,
    vad_start_ms: u64,
    semantic_silence_ms: u64,
    fallback_ms: u64,
}

impl SmartTurn {
    /// Build with no model (fallback-only endpointing) — `set_model` later.
    pub fn new(
        pre_speech_ms: u64,
        vad_start_ms: u64,
        semantic_silence_ms: u64,
        fallback_ms: u64,
    ) -> Self {
        Self {
            model: None,
            buffer: VecDeque::new(),
            now_ms: 0,
            speech_triggered: false,
            speech_event_ms: 0,
            silence_ms: 0,
            analyzed_this_silence: false,
            pre_speech_ms,
            vad_start_ms,
            semantic_silence_ms,
            fallback_ms,
        }
    }

    /// Attach (or replace) the loaded model.
    pub fn set_model(&mut self, model: SmartTurnModel) {
        self.model = Some(model);
    }

    /// True when a semantic model is loaded (turn ends can be semantic).
    /// Only tests need to ask today; production reads the events instead.
    #[cfg(test)]
    pub fn has_model(&self) -> bool {
        self.model.is_some()
    }

    /// Update timing knobs at runtime (protocol `config` message).
    pub fn set_params(
        &mut self,
        pre_speech_ms: u64,
        vad_start_ms: u64,
        semantic_silence_ms: u64,
        fallback_ms: u64,
    ) {
        self.pre_speech_ms = pre_speech_ms;
        self.vad_start_ms = vad_start_ms;
        self.semantic_silence_ms = semantic_silence_ms;
        self.fallback_ms = fallback_ms;
    }

    /// Arm the machine: the VAD confirmed speech. The recorded start time is
    /// this event's time; the segment sent to the model reaches back a
    /// further `pre_speech_ms + vad_start_ms` (the VAD confirms `vad_start_ms`
    /// *after* real speech onset — pipecat's `effective_pre_speech_ms` adds
    /// it back the same way).
    pub fn on_speech_start(&mut self) {
        self.speech_triggered = true;
        if self.speech_event_ms == 0 {
            self.speech_event_ms = self.now_ms;
        }
    }

    /// Append one 20 ms frame. `voiced` is the VAD's newest *raw* window
    /// decision — the silence stopwatch runs on it so "reset on renewed
    /// speech" reacts one window (32 ms) after the voice returns, without
    /// waiting for a full hysteresis-confirmed speech_start.
    pub fn append_frame(&mut self, pcm: &[i16], voiced: bool) -> AppendOutcome {
        let mut outcome = AppendOutcome::default();
        self.buffer.push_back((self.now_ms, pcm.to_vec()));
        self.now_ms += FRAME_MS;
        self.trim_buffer();

        if voiced {
            self.silence_ms = 0;
            self.analyzed_this_silence = false;
            return outcome;
        }
        if !self.speech_triggered {
            return outcome;
        }
        self.silence_ms += FRAME_MS;

        // One model verdict per silence stretch, at the semantic threshold.
        if self.silence_ms >= self.semantic_silence_ms
            && !self.analyzed_this_silence
            && self.model.is_some()
        {
            self.analyzed_this_silence = true;
            match self.run_inference() {
                Ok(p) if p > COMPLETION_THRESHOLD => {
                    self.complete();
                    outcome.turn_end = Some(TurnEnd::Semantic(p));
                    return outcome;
                }
                Ok(_) => {} // incomplete: wait for more speech or the ceiling
                Err(e) => outcome.error = Some(e), // fallback still guards below
            }
        }

        // Hard ceiling: a turn always ends eventually, model or no model.
        if self.silence_ms >= self.fallback_ms {
            self.complete();
            outcome.turn_end = Some(TurnEnd::Fallback);
        }
        outcome
    }

    /// Wipe per-turn state after a turn end (reference `_clear(COMPLETE)`):
    /// tape emptied, machine disarmed. The next turn starts fresh — its
    /// pre-speech lead-in accumulates from audio recorded after this point.
    fn complete(&mut self) {
        self.buffer.clear();
        self.speech_triggered = false;
        self.speech_event_ms = 0;
        self.silence_ms = 0;
        self.analyzed_this_silence = false;
    }

    /// Bound the tape. The reference trims only while waiting for speech;
    /// we apply the same bound always (inference reads at most the last 8 s,
    /// so dropping older audio can't change any verdict) — that keeps memory
    /// flat during arbitrarily long monologues.
    fn trim_buffer(&mut self) {
        let keep_ms = self.pre_speech_ms + self.vad_start_ms + self.fallback_ms + 8_000;
        while let Some((t, _)) = self.buffer.front() {
            if self.now_ms - t > keep_ms {
                self.buffer.pop_front();
            } else {
                break;
            }
        }
    }

    /// Build the segment (speech start minus lead-in, through now) and ask
    /// the model for a completion probability.
    fn run_inference(&mut self) -> Result<f64, String> {
        let from_ms = self
            .speech_event_ms
            .saturating_sub(self.pre_speech_ms + self.vad_start_ms);
        let mut segment: Vec<f32> = Vec::with_capacity(N_SAMPLES);
        for (t, frame) in &self.buffer {
            if *t >= from_ms {
                segment.extend(frame.iter().map(|s| *s as f32 / 32768.0));
            }
        }
        // `model` was checked by the caller; expect() documents the invariant.
        self.model
            .as_mut()
            .expect("run_inference is only called when a model is loaded")
            .predict(&segment)
    }
}

// --- tests ----------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::detect::test_models::smart_turn_model_path;

    const QUIET: [i16; 320] = [0; 320];

    fn loud() -> [i16; 320] {
        let mut f = [0i16; 320];
        for (i, s) in f.iter_mut().enumerate() {
            *s = (((i as f32) / 320.0 * 12.0 * std::f32::consts::TAU).sin() * 9000.0) as i16;
        }
        f
    }

    /// Without a model, the machine must still end every turn — at exactly
    /// the fallback ceiling, and only when armed by a speech_start.
    #[test]
    fn fallback_fires_without_model_and_resets() {
        let mut st = SmartTurn::new(500, 120, 450, 3000);
        // Silence with no prior speech: never fires, buffer stays bounded.
        for _ in 0..1000 {
            let out = st.append_frame(&QUIET, false);
            assert!(out.turn_end.is_none());
        }
        // Speech, then silence: fallback at 3000 ms = 150 frames.
        st.on_speech_start();
        for _ in 0..10 {
            assert!(st.append_frame(&loud(), true).turn_end.is_none());
        }
        let mut fired_at = None;
        for i in 0..200 {
            if let Some(te) = st.append_frame(&QUIET, false).turn_end {
                assert_eq!(te, TurnEnd::Fallback);
                fired_at = Some(i);
                break;
            }
        }
        assert_eq!(fired_at, Some(149), "3000 ms / 20 ms per frame");
        // Disarmed after the turn: more silence fires nothing.
        for _ in 0..300 {
            assert!(st.append_frame(&QUIET, false).turn_end.is_none());
        }
    }

    /// Renewed voice resets the silence stopwatch (the "reset on renewed
    /// speech" rule) — the fallback clock starts over.
    #[test]
    fn renewed_speech_resets_silence_clock() {
        let mut st = SmartTurn::new(500, 120, 450, 1000);
        st.on_speech_start();
        st.append_frame(&loud(), true);
        for _ in 0..49 {
            assert!(st.append_frame(&QUIET, false).turn_end.is_none());
        }
        st.append_frame(&loud(), true); // voice at 980 ms of silence
                                        // Clock restarted: 49 more silent frames still fire nothing…
        for _ in 0..49 {
            assert!(st.append_frame(&QUIET, false).turn_end.is_none());
        }
        // …and the 50th (1000 ms) fires.
        assert_eq!(
            st.append_frame(&QUIET, false).turn_end,
            Some(TurnEnd::Fallback)
        );
    }

    /// The tape never grows past its bound, even during endless speech.
    #[test]
    fn buffer_stays_bounded_during_long_speech() {
        let mut st = SmartTurn::new(500, 120, 450, 3000);
        st.on_speech_start();
        for _ in 0..10_000 {
            st.append_frame(&loud(), true); // 200 s of nonstop speech
        }
        let bound_frames = (500 + 120 + 3000 + 8000) / 20 + 2;
        assert!(
            st.buffer.len() <= bound_frames as usize,
            "buffer holds {} frames",
            st.buffer.len()
        );
    }

    /// With the real model: silence is judged incomplete (stays armed) and
    /// the fallback still closes the turn. Skips when no model is present.
    #[test]
    fn real_model_judges_silence_incomplete() {
        let Some(path) = smart_turn_model_path() else {
            eprintln!("skipping: no smart-turn model found (env EXEC_SMART_TURN_MODEL or ~/.exec/models — run `exec` once to download)");
            return;
        };
        let mut st = SmartTurn::new(500, 120, 450, 3000);
        st.set_model(SmartTurnModel::new(&path).unwrap());
        st.on_speech_start();
        for _ in 0..25 {
            st.append_frame(&loud(), true);
        }
        let mut semantic = None;
        let mut fallback_at = None;
        for i in 0..200 {
            let out = st.append_frame(&QUIET, false);
            assert!(out.error.is_none(), "inference failed: {:?}", out.error);
            match out.turn_end {
                Some(TurnEnd::Semantic(p)) => semantic = Some((i, p)),
                Some(TurnEnd::Fallback) => {
                    fallback_at = Some(i);
                    break;
                }
                None => {}
            }
        }
        // A sine buzz then silence is not a finished sentence: the model
        // must not call it complete, so the fallback closes the turn.
        assert!(semantic.is_none(), "unexpected semantic end: {semantic:?}");
        assert_eq!(fallback_at, Some(149));
    }
}
