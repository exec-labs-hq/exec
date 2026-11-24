use super::*;
use test_models::{load_fixture, silero_model_path};

fn frames(audio: &[i16]) -> impl Iterator<Item = &[i16]> {
    audio
        .as_chunks::<320>()
        .0
        .iter()
        .map(|frame| frame.as_slice())
}

/// Flatten detector output per frame into (frame index, out) pairs.
fn run_over(det: &mut Detector, audio: &[i16]) -> Vec<(usize, DetectOut)> {
    let mut all = Vec::new();
    let mut outs = Vec::new();
    for (i, frame) in frames(audio).enumerate() {
        det.process_frame(&CaptureFrame::from(frame.to_vec()), &mut outs);
        for o in outs.drain(..) {
            all.push((i, o));
        }
    }
    all
}

fn events(all: &[(usize, DetectOut)]) -> Vec<(usize, EventKind, Option<f64>)> {
    all.iter()
        .filter_map(|(i, o)| match o {
            DetectOut::Event {
                kind, confidence, ..
            } => Some((*i, *kind, *confidence)),
            _ => None,
        })
        .collect()
}

/// Without any model config, the detector ships 24 kHz provider frames
/// with no events or errors. The stateful resampler has one startup-frame
/// latency while its filter fills.
#[test]
fn no_models_means_passthrough() {
    let mut outs = Vec::new();
    let mut det = Detector::new(DetectConfig::default(), &mut outs);
    assert!(outs.is_empty());
    let audio = vec![100i16; 320 * 50];
    let all = run_over(&mut det, &audio);
    assert_eq!(all.len(), 49);
    assert!(all
        .iter()
        .all(|(_, o)| matches!(o, DetectOut::Frame(f) if f.len() == 960)));
}

#[test]
fn muted_capture_never_emits_frames_or_perception_events() {
    let mut outs = Vec::new();
    let mut det = Detector::new(
        DetectConfig {
            muted: true,
            ..Default::default()
        },
        &mut outs,
    );
    det.process_frame(&CaptureFrame::from(vec![100i16; 320]), &mut outs);
    assert!(outs.is_empty(), "muted capture must not leave exec-audiod");
}

#[test]
fn muting_resets_uplink_resampler_history() {
    let mut outs = Vec::new();
    let mut det = Detector::new(DetectConfig::default(), &mut outs);
    let frame = CaptureFrame::from(vec![100i16; 320]);
    det.process_frame(&frame, &mut outs);
    det.process_frame(&frame, &mut outs);
    assert!(outs.iter().any(|out| matches!(out, DetectOut::Frame(_))));
    outs.clear();

    det.apply_config(
        &ConfigPatch {
            muted: Some(true),
            ..Default::default()
        },
        &mut outs,
    );
    det.apply_config(
        &ConfigPatch {
            muted: Some(false),
            ..Default::default()
        },
        &mut outs,
    );
    det.process_frame(&frame, &mut outs);
    assert!(
        outs.is_empty(),
        "unmute starts with fresh resampler history"
    );
}

#[test]
fn uplink_frames_are_24khz_pcm_with_stable_duration() {
    let pcm: Vec<i16> = (0..320).map(|n| n as i16).collect();
    let mut uplink = UplinkResampler::new();
    assert!(uplink.process_frame(&pcm).is_none());
    let bytes = uplink
        .process_frame(&pcm)
        .expect("the stream emits one complete 20 ms frame after startup");
    assert_eq!(bytes.len(), 960);
}

/// Gating without a VAD must fail closed: one warning and no microphone
/// frame leaves exec-audiod until a valid Silero model is available.
#[test]
fn gating_without_vad_fails_closed_with_one_warning() {
    let mut outs = Vec::new();
    let mut det = Detector::new(
        DetectConfig {
            ship_all: false,
            ..Default::default()
        },
        &mut outs,
    );
    let audio = vec![0i16; 320 * 20];
    let all = run_over(&mut det, &audio);
    let errors: Vec<_> = all
        .iter()
        .filter(|(_, o)| matches!(o, DetectOut::Error(_)))
        .collect();
    assert_eq!(errors.len(), 1, "warned exactly once");
    let frames_out = all
        .iter()
        .filter(|(_, o)| matches!(o, DetectOut::Frame(_)))
        .count();
    assert_eq!(frames_out, 0);
}

/// A bad model path reports an error and degrades instead of dying.
#[test]
fn bad_model_path_reports_error_and_degrades() {
    let mut outs = Vec::new();
    let det = Detector::new(
        DetectConfig {
            silero_model: Some("/nonexistent/silero.onnx".into()),
            ..Default::default()
        },
        &mut outs,
    );
    assert_eq!(outs.len(), 1);
    assert!(det.vad.is_none());
}

#[test]
fn speech_burst_fixture_yields_start_end_turnend() {
    let Some(silero) = silero_model_path() else {
        eprintln!("skipping: Silero model not found for fixture test");
        return;
    };
    let mut outs = Vec::new();
    let mut det = Detector::new(
        DetectConfig {
            silero_model: Some(silero),
            ..Default::default()
        },
        &mut outs,
    );
    assert!(outs.is_empty(), "models load cleanly: {outs:?}");
    let audio = load_fixture("speech_burst.wav");
    let all = run_over(&mut det, &audio);
    let evs = events(&all);
    assert_eq!(evs.len(), 3, "exactly three events, got {evs:?}");
    let (t0, k0, c0) = evs[0];
    let (t1, k1, c1) = evs[1];
    let (t2, k2, c2) = evs[2];
    assert_eq!(k0, EventKind::SpeechStart);
    assert!((53..=70).contains(&t0), "speech_start at frame {t0}");
    assert_eq!(c0, None);
    assert_eq!(k1, EventKind::SpeechEnd);
    assert!((95..=120).contains(&t1), "speech_end at frame {t1}");
    assert_eq!(c1, None);
    assert_eq!(k2, EventKind::TurnEnd);
    assert!((185..=210).contains(&t2), "turn_end at frame {t2}");
    assert_eq!(c2, None, "fallback turn ends carry no confidence");
}

#[test]
fn gated_shipping_ships_speech_with_preroll_and_tail() {
    let Some(silero) = silero_model_path() else {
        eprintln!("skipping: no silero model for gating test");
        return;
    };
    let mut outs = Vec::new();
    let mut det = Detector::new(
        DetectConfig {
            ship_all: false,
            silero_model: Some(silero),
            ..Default::default()
        },
        &mut outs,
    );
    let audio = load_fixture("speech_burst.wav");
    let all = run_over(&mut det, &audio);
    let evs = events(&all);
    let start_at = evs
        .iter()
        .find(|(_, k, _)| *k == EventKind::SpeechStart)
        .map(|(i, _, _)| *i)
        .expect("speech_start fires");
    let end_at = evs
        .iter()
        .find(|(_, k, _)| *k == EventKind::SpeechEnd)
        .map(|(i, _, _)| *i)
        .expect("speech_end fires");

    let shipped: Vec<usize> = all
        .iter()
        .filter(|(_, o)| matches!(o, DetectOut::Frame(_)))
        .map(|(i, _)| *i)
        .collect();
    assert!(shipped.iter().all(|i| *i >= start_at), "leaked early frame");
    let at_start = shipped.iter().filter(|i| **i == start_at).count();
    assert_eq!(at_start, 32, "pre-roll (31) + the confirming frame");
    let last = *shipped.last().unwrap();
    assert!(
        (end_at + 12..=end_at + 14).contains(&last),
        "last shipped frame {last} vs speech_end {end_at}"
    );
    assert!(shipped.len() < 150, "shipped {} frames", shipped.len());
}
