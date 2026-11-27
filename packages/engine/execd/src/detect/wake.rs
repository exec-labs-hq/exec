//! Hearing the wake phrase ("Hey Exec") while the microphone is muted, without letting audio out.
//!
//! Why: hands-free should start by voice. The privacy stop still holds: while muted, nothing but the
//! fact that the phrase was heard leaves exec-audiod, exactly like `watch_speech`. The detector only
//! runs while muted and asked for (`wake_listen`), so a live call never pays for it.
//! How it fits: `Detector::process_frame` (muted branch) -> `wake_frame` -> [`WakeSpotter`] ->
//! `wake` event. The model lives in `wake_model.rs`; this file owns the decision: how many
//! confident windows count as a wake, and how long to stay quiet afterwards.
//!
//! Plain English: sound is cut into 80 ms pieces and each piece gets a 0..1 score for "was that
//! the phrase". One lucky piece is not enough (a stray syllable spikes once; the phrase holds
//! several in a row). After a wake it ignores the next two seconds so one phrase wakes once.

use super::wake_debug::WakeDebug;
use super::wake_model::OnnxWakeScorer;
use super::{CaptureFrame, DetectOut, Detector};
use crate::protocol::EventKind;

/// Samples per scored piece: 80 ms at 16 kHz, the size the model was trained on.
pub(super) const CHUNK_SAMPLES: usize = 1280;
/// Score at or above which a piece counts as the phrase. Chosen with `CONFIRM_*` on held-out
/// speakers in wake-up-model (manifest.json): a moderate bar plus 4 confident pieces of 5 keeps
/// recall high across voices while a single loud or similar-sounding piece never wakes.
pub(super) const THRESHOLD: f32 = 0.7;
/// Confident pieces needed to wake, within the last `CONFIRM_WINDOW` pieces. One wobble in a real
/// voice (a dip mid-phrase) must not cancel the wake, so they need not be consecutive.
pub(super) const CONFIRM_CHUNKS: u32 = 4;
pub(super) const CONFIRM_WINDOW: u32 = 5;
/// Pieces ignored after a wake (2 s). Counted in audio, so it is the same in tests and live.
pub(super) const COOLDOWN_CHUNKS: u32 = 25;

/// Scores one 80 ms piece. `None` while the model is still warming up.
pub(super) trait WakeScorer: Send {
    fn score(&mut self, chunk: &[i16]) -> Result<Option<f32>, String>;
    /// Forget buffered audio, so audio from before a pause can never wake after it.
    fn reset(&mut self);
}

/// Scorer plus the confirmation and cooldown rules around it.
pub(super) struct WakeSpotter {
    scorer: Box<dyn WakeScorer>,
    pending: Vec<i16>,
    /// One bit per recent piece, newest lowest: 1 = confident. Only `CONFIRM_WINDOW` bits count.
    recent: u32,
    cooldown: u32,
    debug: Option<WakeDebug>,
}

impl WakeSpotter {
    pub(super) fn new(scorer: Box<dyn WakeScorer>) -> Self {
        Self {
            scorer,
            pending: Vec::with_capacity(CHUNK_SAMPLES * 2),
            recent: 0,
            cooldown: 0,
            debug: WakeDebug::from_env(),
        }
    }

    /// Feed one frame. `Some(score)` when the phrase was just confirmed. An error means the model
    /// failed and will not heal by retrying.
    pub(super) fn push(&mut self, pcm: &[i16]) -> Result<Option<f32>, String> {
        self.pending.extend_from_slice(pcm);
        let mut woke = None;
        while self.pending.len() >= CHUNK_SAMPLES {
            let chunk: Vec<i16> = self.pending.drain(..CHUNK_SAMPLES).collect();
            let score = self.scorer.score(&chunk)?;
            if self.cooldown > 0 {
                self.cooldown -= 1;
                if let Some(d) = &mut self.debug {
                    d.observe(&chunk, score, false);
                }
                continue;
            }
            let before = woke;
            match score {
                Some(s) => {
                    self.recent = (self.recent << 1 | u32::from(s >= THRESHOLD))
                        & ((1 << CONFIRM_WINDOW) - 1);
                    if self.recent.count_ones() >= CONFIRM_CHUNKS {
                        self.recent = 0;
                        self.cooldown = COOLDOWN_CHUNKS;
                        woke = Some(s);
                    }
                }
                None => self.recent = 0, // still warming up: no evidence yet
            }
            if let Some(d) = &mut self.debug {
                d.observe(&chunk, score, woke != before);
            }
        }
        Ok(woke)
    }

    /// Drop audio and partial confirmation. The cooldown stays: it is about what was just heard.
    pub(super) fn reset(&mut self) {
        self.pending.clear();
        self.recent = 0;
        self.scorer.reset();
    }
}

/// A model that cannot load or run: say why for the log, and tell the core in a typed event so it
/// can show that listening is not working instead of pretending.
fn fail(outs: &mut Vec<DetectOut>, message: String) {
    outs.push(DetectOut::Error(message));
    outs.push(DetectOut::Event {
        kind: EventKind::WakeFailed,
        confidence: None,
        echo: None,
    });
}

impl Detector {
    /// Bring the spotter in line with the config: load the models when listening is asked for,
    /// free them when it is not, and forget buffered audio whenever the listening condition flips.
    pub(super) fn sync_wake(&mut self, was_listening: bool, outs: &mut Vec<DetectOut>) {
        let listening = self.cfg.muted && self.cfg.wake_listen;
        if !self.cfg.wake_listen {
            self.wake = None;
            self.wake_attempted = None;
            return;
        }
        // Load only when it can be used: while unmuted (in a call) nothing is scored, so a load
        // there would cost time and memory for no effect, and a failure would be reported early.
        if listening && self.wake_attempted.as_ref() != Some(&self.cfg.wake_model_dir) {
            self.wake_attempted = Some(self.cfg.wake_model_dir.clone());
            self.wake = None;
            match &self.cfg.wake_model_dir {
                Some(dir) => match OnnxWakeScorer::load(dir) {
                    Ok(scorer) => self.wake = Some(WakeSpotter::new(Box::new(scorer))),
                    Err(e) => fail(outs, e),
                },
                None => fail(
                    outs,
                    "wake word disabled: no wake_model_dir configured".into(),
                ),
            }
        }
        if listening != was_listening {
            if let Some(wake) = &mut self.wake {
                wake.reset();
            }
        }
    }

    /// One muted frame while listening: at most one `wake` event, never audio.
    pub(super) fn wake_frame(&mut self, frame: &CaptureFrame, outs: &mut Vec<DetectOut>) {
        let Some(wake) = &mut self.wake else {
            return;
        };
        match wake.push(frame.pcm.as_slice()) {
            Ok(Some(score)) => outs.push(DetectOut::Event {
                kind: EventKind::Wake,
                confidence: Some(f64::from(score)),
                echo: None,
            }),
            Ok(None) => {}
            Err(e) => {
                fail(outs, format!("wake word disabled: {e}"));
                self.wake = None;
            }
        }
    }
}

#[cfg(test)]
#[path = "wake_tests.rs"]
mod tests;
