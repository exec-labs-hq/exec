//! Acoustic echo cancellation — how Exec stops hearing itself.
//!
//! What: a tiny trait (`AecBackend`) over echo-cancellation engines, plus
//! the WebRTC AEC3 implementation (echo cancellation + noise suppression +
//! automatic gain control) and a pass-through fallback.
//! Why: Exec speaks through the speakers while listening on the mic. Without
//! AEC every playback word comes right back in the mic frames, the recognizer
//! hears Exec's own voice, and the assistant talks to itself forever.
//! Data flow: `duplex.rs feeds each 10 ms of speaker audio to
//! process_render() and each 10 ms of mic audio through process_capture(),
//! which rewrites the mic audio with the speaker sound subtracted`.
//!
//! Plain English: the canceller keeps a short memory of what just went to
//! the speakers ("render"). For every slice of microphone sound
//! ("capture") it estimates how the room turned speaker sound into mic
//! echo — including how long the sound took to come back — and subtracts
//! its estimate, leaving mostly the human. It works in fixed 10 ms slices
//! at 16 kHz: 160 numbers per slice, no more, no less. One instance is
//! owned by a single thread; render and capture calls simply alternate.
//!
//! Backend choice: the primary backend is the `webrtc-audio-processing`
//! crate (WebRTC AEC3, compiled from bundled C++ sources — verified to
//! build on macOS with meson/ninja). A speexdsp-based canceller was the
//! planned fallback had that build failed; it wasn't needed, so it is not
//! compiled in — this trait is the seam where it would slot. Building with
//! `--no-default-features` yields the honest pass-through backend and the
//! engine reports `aec:"none"` in `ready` so the core can warn the user.

use crate::protocol::AecKind;

/// Samples per AEC block: 10 ms at 16 kHz. WebRTC's processing unit; the
/// duplex pumps slice all audio to this size before calling the backend.
pub const AEC_BLOCK: usize = 160;

/// One echo-cancellation engine. `Send` because it is created on the main
/// thread and then moved into (owned by) the capture pump thread.
pub trait AecBackend: Send {
    /// Which backend this is, reported to the core in `ready`.
    fn kind(&self) -> AecKind;

    /// Feed 10 ms of audio that is about to reach the speakers (the
    /// "far end"). Must be called in play order; the backend's delay
    /// estimator lines these up against later mic audio itself.
    fn process_render(&mut self, block: &[i16; AEC_BLOCK]);

    /// Clean 10 ms of mic audio in place: echo of previously rendered audio
    /// is subtracted, noise suppressed and gain normalized (backend
    /// permitting). What remains is what the human actually said.
    fn process_capture(&mut self, block: &mut [i16; AEC_BLOCK]);
}

/// Build the best backend this binary was compiled with: WebRTC when the
/// `webrtc-aec` feature is on (the default), otherwise pass-through.
pub fn create_backend() -> Box<dyn AecBackend> {
    #[cfg(feature = "webrtc-aec")]
    {
        match webrtc::WebRtcAec::new() {
            Ok(aec) => return Box::new(aec),
            Err(e) => {
                // Startup failure (not build failure) — extremely unlikely;
                // degrade loudly rather than refuse to run.
                eprintln!(
                    "exec-audiod: WebRTC AEC init failed ({e}), running without echo cancellation"
                );
            }
        }
    }
    Box::new(NoneAec)
}

// --- pass-through backend -------------------------------------------------

/// No-op backend: mic audio passes through untouched. Exists so the engine
/// still runs (and honestly reports `aec:"none"`) when built without the
/// WebRTC feature or if AEC initialization fails at runtime.
pub struct NoneAec;

impl AecBackend for NoneAec {
    fn kind(&self) -> AecKind {
        AecKind::None
    }
    fn process_render(&mut self, _block: &[i16; AEC_BLOCK]) {}
    fn process_capture(&mut self, _block: &mut [i16; AEC_BLOCK]) {}
}

// --- WebRTC backend ---------------------------------------------------------

#[cfg(feature = "webrtc-aec")]
mod webrtc {
    use super::{AecBackend, AEC_BLOCK};
    use crate::protocol::AecKind;
    use webrtc_audio_processing::Processor;
    use webrtc_audio_processing_config::{
        AdaptiveDigital, Config, EchoCanceller, GainController, GainController2, HighPassFilter,
        NoiseSuppression,
    };

    /// WebRTC AudioProcessing (AEC3) wrapper. Holds reusable f32 buffers so
    /// the steady state allocates nothing.
    pub struct WebRtcAec {
        inner: Processor,
        /// Scratch frame in the [channel][sample] f32 layout WebRTC wants.
        scratch: Vec<Vec<f32>>,
    }

    impl WebRtcAec {
        /// Create and configure the processor for 16 kHz mono with AEC3 +
        /// noise suppression + AGC2 enabled.
        pub fn new() -> Result<Self, String> {
            let inner = Processor::new(crate::protocol::SAMPLE_RATE).map_err(|e| e.to_string())?;
            debug_assert_eq!(inner.num_samples_per_frame(), AEC_BLOCK);
            inner.set_config(Config {
                // Full AEC3 with its own delay estimator: we deliberately do
                // NOT set stream_delay_ms — the render tap in duplex.rs leads
                // the physical speaker by an unknown device latency, and the
                // estimator measures exactly that gap.
                echo_canceller: Some(EchoCanceller::Full {
                    stream_delay_ms: None,
                }),
                // Moderate NS keeps fan hum out of captured speech without robotizing it.
                noise_suppression: Some(NoiseSuppression::default()),
                // AGC2 adaptive digital: normalizes quiet talkers so realtime input
                // sees stable levels. Applied after AEC+NS, with a −50 dBFS
                // noise ceiling so it never pumps up echo residue.
                gain_controller: Some(GainController::GainController2(GainController2 {
                    adaptive_digital: Some(AdaptiveDigital::default()),
                    ..Default::default()
                })),
                // High-pass is strongly recommended alongside AEC (kills DC/rumble).
                high_pass_filter: Some(HighPassFilter::default()),
                ..Default::default()
            });
            Ok(Self {
                inner,
                scratch: vec![vec![0.0; AEC_BLOCK]],
            })
        }

        fn load(&mut self, block: &[i16; AEC_BLOCK]) {
            for (dst, src) in self.scratch[0].iter_mut().zip(block.iter()) {
                *dst = *src as f32 / 32768.0;
            }
        }
    }

    impl AecBackend for WebRtcAec {
        fn kind(&self) -> AecKind {
            AecKind::Webrtc
        }

        fn process_render(&mut self, block: &[i16; AEC_BLOCK]) {
            self.load(block);
            // Render errors are not actionable mid-stream; skipping one block
            // only ages the echo model by 10 ms.
            let _ = self.inner.process_render_frame(&mut self.scratch);
        }

        fn process_capture(&mut self, block: &mut [i16; AEC_BLOCK]) {
            self.load(block);
            if self.inner.process_capture_frame(&mut self.scratch).is_ok() {
                for (dst, src) in block.iter_mut().zip(self.scratch[0].iter()) {
                    *dst = (src.clamp(-1.0, 1.0) * 32767.0) as i16;
                }
            }
            // On error the block stays as raw mic audio — degraded but audible.
        }
    }
}

// --- tests ----------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn none_backend_is_transparent() {
        let mut aec = NoneAec;
        let mut block = [0i16; AEC_BLOCK];
        for (i, s) in block.iter_mut().enumerate() {
            *s = (i as i16) * 3;
        }
        let original = block;
        aec.process_render(&[100; AEC_BLOCK]);
        aec.process_capture(&mut block);
        assert_eq!(block, original);
    }

    /// End-to-end sanity for the real backend: a pure echo (capture = scaled
    /// copy of render) must be strongly attenuated once AEC3 converges.
    #[cfg(feature = "webrtc-aec")]
    #[test]
    fn webrtc_cancels_synthetic_echo() {
        let mut aec = create_backend();
        assert_eq!(aec.kind(), AecKind::Webrtc);
        let mut in_rms = 0.0f64;
        let mut out_rms = 0.0f64;
        for frame in 0..300 {
            let mut render = [0i16; AEC_BLOCK];
            for (i, s) in render.iter_mut().enumerate() {
                let t = (frame * AEC_BLOCK + i) as f32 / 16_000.0;
                *s = ((t * 300.0 * std::f32::consts::TAU).sin() * 12_000.0) as i16;
            }
            let mut capture = render.map(|s| s / 3); // echo at −9.5 dB
            aec.process_render(&render);
            let rms_before = (capture.iter().map(|s| (*s as f64).powi(2)).sum::<f64>()
                / AEC_BLOCK as f64)
                .sqrt();
            aec.process_capture(&mut capture);
            let rms_after = (capture.iter().map(|s| (*s as f64).powi(2)).sum::<f64>()
                / AEC_BLOCK as f64)
                .sqrt();
            // Only measure after the canceller has had 2 s to converge.
            if frame >= 200 {
                in_rms += rms_before;
                out_rms += rms_after;
            }
        }
        assert!(
            out_rms < in_rms * 0.2,
            "echo not cancelled: in {in_rms:.1} out {out_rms:.1}"
        );
    }
}
