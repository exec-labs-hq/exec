//! Hearing that someone talks while muted, without letting any audio out.
//!
//! Why: a person who lets go of the talk keys and keeps talking is not heard, and nothing tells them.
//! While the core asks for it (`watch_speech`), a muted detector still runs voice activity and reports
//! `speech_start`, and nothing else: no frame, no turn, no pre-roll. The privacy stop holds, because
//! audio never leaves exec-audiod; only the fact that someone is talking does.

use super::silero::VadTransition;
use super::{CaptureFrame, DetectOut, Detector};
use crate::protocol::EventKind;

impl Detector {
    /// One muted frame while watching: at most one `speech_start` event, never audio.
    pub(super) fn watch_frame(&mut self, frame: &CaptureFrame, outs: &mut Vec<DetectOut>) {
        let Some(vad) = &mut self.vad else {
            return;
        };
        let mut transitions = Vec::new();
        if let Err(e) = vad.push_frame(frame.pcm.as_slice(), &mut transitions) {
            outs.push(DetectOut::Error(format!("VAD disabled: {e}")));
            self.vad = None;
            return;
        }
        if transitions.contains(&VadTransition::SpeechStart) {
            outs.push(DetectOut::Event {
                kind: EventKind::SpeechStart,
                confidence: None,
                echo: frame.echo,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::detect::test_models::{load_fixture, silero_model_path};
    use crate::detect::DetectConfig;
    use crate::protocol::ConfigPatch;

    fn detector(path: String, muted: bool, watch_speech: bool) -> Detector {
        let config = DetectConfig {
            silero_model: Some(path),
            muted,
            watch_speech,
            ..Default::default()
        };
        Detector::new(config, &mut Vec::new())
    }

    fn feed(det: &mut Detector, audio: &[i16]) -> Vec<DetectOut> {
        let mut outs = Vec::new();
        for frame in audio.as_chunks::<320>().0 {
            det.process_frame(&CaptureFrame::from(frame.to_vec()), &mut outs);
        }
        outs
    }

    fn is_start(out: &DetectOut) -> bool {
        matches!(
            out,
            DetectOut::Event {
                kind: EventKind::SpeechStart,
                ..
            }
        )
    }

    #[test]
    fn a_watching_muted_detector_reports_speech_and_no_audio() {
        let Some(path) = silero_model_path() else {
            eprintln!("skipping: no silero model available");
            return;
        };
        let audio = load_fixture("speech_burst.wav");
        let outs = feed(&mut detector(path.clone(), true, true), &audio);
        assert_eq!(outs.len(), 1, "only one speech_start leaves: {outs:?}");
        assert!(is_start(&outs[0]));
        assert!(
            feed(&mut detector(path, true, false), &audio).is_empty(),
            "muted without watching stays silent"
        );
    }

    #[test]
    fn talking_that_continues_through_the_release_is_reported() {
        let Some(path) = silero_model_path() else {
            eprintln!("skipping: no silero model available");
            return;
        };
        let audio = load_fixture("speech_burst.wav"); // voice ≈ frames 50..90
        let (held, released) = audio.split_at(320 * 72);
        let mut det = detector(path, false, false);
        assert!(
            feed(&mut det, held).iter().any(is_start),
            "heard while held"
        );
        let release = ConfigPatch {
            muted: Some(true),
            watch_speech: Some(true),
            ..Default::default()
        };
        det.apply_config(&release, &mut Vec::new());
        let outs = feed(&mut det, released);
        assert!(outs.iter().any(is_start), "still talking: {outs:?}");
        assert!(!outs.iter().any(|out| matches!(out, DetectOut::Frame(_))));
    }
}
