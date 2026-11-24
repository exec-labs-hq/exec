use super::*;
use crate::protocol::ConfigPatch;
use std::collections::VecDeque;

struct Scripted {
    scores: VecDeque<Result<Option<f32>, String>>,
    resets: usize,
}

impl WakeScorer for Scripted {
    fn score(&mut self, _chunk: &[i16]) -> Result<Option<f32>, String> {
        self.scores.pop_front().unwrap_or(Ok(Some(0.0)))
    }
    fn reset(&mut self) {
        self.resets += 1;
    }
}

fn spotter(scores: &[Option<f32>]) -> WakeSpotter {
    WakeSpotter::new(Box::new(Scripted {
        scores: scores.iter().map(|s| Ok(*s)).collect(),
        resets: 0,
    }))
}

fn piece() -> Vec<i16> {
    vec![0; CHUNK_SAMPLES]
}

fn feed(s: &mut WakeSpotter, n: usize) -> Vec<f32> {
    (0..n).filter_map(|_| s.push(&piece()).unwrap()).collect()
}

const HI: f32 = 0.95;
const N: usize = CONFIRM_CHUNKS as usize;

#[test]
fn gate_matches_shared_python_test_vectors() {
    let raw = include_str!("../../../wake-up-model/gate_vectors.json");
    let doc: serde_json::Value = serde_json::from_str(raw).expect("valid gate_vectors.json");
    let cfg = &doc["config"];
    assert_eq!(cfg["threshold"].as_f64().unwrap() as f32, THRESHOLD);
    assert_eq!(
        cfg["confirm_chunks"].as_u64().unwrap() as u32,
        CONFIRM_CHUNKS
    );
    assert_eq!(
        cfg["confirm_window"].as_u64().unwrap() as u32,
        CONFIRM_WINDOW
    );
    assert_eq!(
        cfg["cooldown_chunks"].as_u64().unwrap() as u32,
        COOLDOWN_CHUNKS
    );

    for case in doc["cases"].as_array().expect("cases") {
        let name = case["name"].as_str().unwrap();
        let scores: Vec<Option<f32>> = case["scores"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_f64().map(|x| x as f32))
            .collect();
        let expected: Vec<usize> = case["expected_indices"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_u64().unwrap() as usize)
            .collect();
        let mut s = spotter(&scores);
        let got: Vec<usize> = (0..scores.len())
            .filter(|_| s.push(&piece()).unwrap().is_some())
            .collect();
        assert_eq!(got, expected, "vector mismatch on {name}");
    }
}

#[test]
fn reset_forgets_audio_and_partial_confirmation_but_not_the_cooldown() {
    let mut s = spotter(&[Some(HI); 3 * N]);
    feed(&mut s, N - 1);
    s.reset();
    assert!(
        feed(&mut s, 1).is_empty(),
        "streak must restart after reset"
    );

    let mut s = spotter(&[Some(HI); 3 * N]);
    s.push(&vec![0; CHUNK_SAMPLES / 2]).unwrap();
    s.reset();
    assert!(s.push(&vec![0; CHUNK_SAMPLES / 2]).unwrap().is_none());

    let mut s = spotter(&[Some(HI); 3 * N]);
    assert_eq!(feed(&mut s, N).len(), 1);
    s.reset();
    assert!(feed(&mut s, N).is_empty(), "cooldown survives reset");
}

#[test]
fn audio_arrives_in_20ms_frames_and_pieces_form_across_them() {
    let mut s = spotter(&[Some(HI); N]);
    let frame = vec![0i16; 320];
    let woke: Vec<_> = (0..4 * N).filter_map(|_| s.push(&frame).unwrap()).collect();
    assert_eq!(woke.len(), 1);
}

#[test]
fn a_scorer_error_surfaces() {
    let mut s = WakeSpotter::new(Box::new(Scripted {
        scores: VecDeque::from([Err("boom".to_string())]),
        resets: 0,
    }));
    assert_eq!(s.push(&piece()).unwrap_err(), "boom");
}

fn detector(scores: &[Option<f32>]) -> Detector {
    let mut det = Detector::new(Default::default(), &mut Vec::new());
    det.cfg.wake_model_dir = Some("/injected".into());
    det.wake_attempted = Some(Some("/injected".into()));
    det.wake = Some(spotter(scores));
    det
}

fn config(det: &mut Detector, muted: bool, wake_listen: bool) -> Vec<DetectOut> {
    let mut outs = Vec::new();
    det.apply_config(
        &ConfigPatch {
            muted: Some(muted),
            wake_listen: Some(wake_listen),
            ..Default::default()
        },
        &mut outs,
    );
    outs
}

fn run(det: &mut Detector, frames: usize) -> Vec<DetectOut> {
    let mut outs = Vec::new();
    for _ in 0..frames {
        det.process_frame(&CaptureFrame::from(vec![0i16; 320]), &mut outs);
    }
    outs
}

fn wakes(outs: &[DetectOut]) -> usize {
    outs.iter()
        .filter(|o| {
            matches!(
                o,
                DetectOut::Event {
                    kind: EventKind::Wake,
                    ..
                }
            )
        })
        .count()
}

#[test]
fn muted_and_listening_reports_the_wake_and_ships_no_audio() {
    let mut det = detector(&[Some(HI); 16]);
    config(&mut det, true, true);
    let outs = run(&mut det, 16);
    assert_eq!(wakes(&outs), 1);
    assert!(outs.iter().all(|o| !matches!(o, DetectOut::Frame(_))));
}

#[test]
fn not_listening_or_not_muted_never_wakes_and_off_frees_models() {
    let mut det = detector(&[Some(HI); 16]);
    config(&mut det, true, false);
    assert!(det.wake.is_none());
    assert_eq!(wakes(&run(&mut det, 16)), 0);

    let mut det = detector(&[Some(HI); 16]);
    config(&mut det, false, true);
    assert_eq!(wakes(&run(&mut det, 16)), 0);
}

#[test]
fn missing_or_unloadable_model_dir_reports_wake_failed_once_on_mute() {
    let mut det = Detector::new(Default::default(), &mut Vec::new());
    let mut outs = Vec::new();
    det.apply_config(
        &ConfigPatch {
            muted: Some(true),
            wake_listen: Some(true),
            ..Default::default()
        },
        &mut outs,
    );
    assert!(outs.iter().any(|o| matches!(
        o,
        DetectOut::Event {
            kind: EventKind::WakeFailed,
            ..
        }
    )));
    outs.clear();
    det.apply_config(
        &ConfigPatch {
            muted: Some(true),
            ..Default::default()
        },
        &mut outs,
    );
    assert!(outs.is_empty(), "missing dir reported once");

    let mut det = Detector::new(Default::default(), &mut Vec::new());
    let patch = |muted| ConfigPatch {
        muted: Some(muted),
        wake_listen: Some(true),
        wake_model_dir: Some("/nonexistent/wake".into()),
        ..Default::default()
    };
    det.apply_config(&patch(false), &mut outs);
    assert!(outs.is_empty(), "unmuted call does not load or fail");
    det.apply_config(&patch(true), &mut outs);
    assert!(outs.iter().any(|o| matches!(o, DetectOut::Error(_))));
}

#[test]
fn failing_model_disables_wake_and_call_transition_drops_buffered_audio() {
    let mut det = Detector::new(Default::default(), &mut Vec::new());
    det.cfg.wake_model_dir = Some("/injected".into());
    det.wake_attempted = Some(Some("/injected".into()));
    det.wake = Some(WakeSpotter::new(Box::new(Scripted {
        scores: VecDeque::from([Err("boom".to_string())]),
        resets: 0,
    })));
    config(&mut det, true, true);
    let outs = run(&mut det, 4);
    assert!(outs.iter().any(|o| matches!(
        o,
        DetectOut::Event {
            kind: EventKind::WakeFailed,
            ..
        }
    )));
    assert!(det.wake.is_none());

    let mut det = detector(&[Some(HI); 16]);
    config(&mut det, true, true);
    run(&mut det, 3);
    config(&mut det, false, true);
    config(&mut det, true, true);
    assert_eq!(wakes(&run(&mut det, 4)), 0);
}
