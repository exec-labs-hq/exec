use super::*;
use crate::detect::test_models::load_fixture;
use crate::detect::wake::THRESHOLD;
use crate::detect::{CaptureFrame, DetectConfig, DetectOut, Detector};
use crate::protocol::EventKind;
use std::path::{Path, PathBuf};
use std::time::Instant;

fn shipped_phrase_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../wake-up-model/hey_exec.onnx")
}

fn find_base_models_dir() -> Option<PathBuf> {
    if let Ok(raw) = std::env::var("EXEC_WAKE_MODEL_DIR") {
        let p = PathBuf::from(raw);
        if p.join(MEL_FILE).exists() && p.join(EMBEDDING_FILE).exists() {
            return Some(p);
        }
    }
    let home = PathBuf::from(std::env::var_os("HOME")?);
    let candidates = [
        home.join(".exec/models/wake"),
        home.join("Library/Application Support/com.exec.app/models/wake"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../wake-up-model/.cache/base"),
    ];
    candidates
        .into_iter()
        .find(|d| d.join(MEL_FILE).exists() && d.join(EMBEDDING_FILE).exists())
}

/// Stage a clean directory pairing cached base models with the repo's shipped `hey_exec.onnx`.
fn stage_shipped_wake_dir() -> Option<PathBuf> {
    let Some(base) = find_base_models_dir() else {
        assert!(
            std::env::var("EXEC_WAKE_MODEL_REQUIRED").as_deref() != Ok("1"),
            "EXEC_WAKE_MODEL_REQUIRED=1 but wake base models were not found"
        );
        eprintln!("skipping full 3-ONNX fixture test: base models not cached locally");
        return None;
    };
    let dir = std::env::temp_dir().join(format!("exec-wake-ci-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("create stage dir");
    std::fs::copy(base.join(MEL_FILE), dir.join(MEL_FILE)).expect("copy mel");
    std::fs::copy(base.join(EMBEDDING_FILE), dir.join(EMBEDDING_FILE)).expect("copy embedding");
    std::fs::copy(shipped_phrase_path(), dir.join(PHRASE_FILE)).expect("copy hey_exec.onnx");
    Some(dir)
}

fn replay_muted(dir: &Path, pcm: &[i16]) -> (Vec<f64>, usize) {
    let mut outs = Vec::new();
    let mut det = Detector::new(
        DetectConfig {
            muted: true,
            wake_listen: true,
            wake_model_dir: Some(dir.to_string_lossy().into_owned()),
            ..Default::default()
        },
        &mut outs,
    );
    assert!(outs.is_empty(), "wake models must load cleanly: {outs:?}");

    let mut padded = vec![0i16; 16_000 * 2];
    padded.extend_from_slice(pcm);
    padded.extend(std::iter::repeat_n(0i16, 16_000));

    let mut confidences = Vec::new();
    let mut frames_shipped = 0;
    for chunk in padded.as_chunks::<320>().0 {
        det.process_frame(&CaptureFrame::from(chunk.to_vec()), &mut outs);
        for out in outs.drain(..) {
            match out {
                DetectOut::Frame(_) => frames_shipped += 1,
                DetectOut::Event {
                    kind: EventKind::Wake,
                    confidence,
                    ..
                } => confidences.push(confidence.unwrap_or(0.0)),
                DetectOut::Error(e) => panic!("unexpected detector error: {e}"),
                _ => {}
            }
        }
    }
    (confidences, frames_shipped)
}

#[test]
fn shipped_phrase_classifier_loads_and_outputs_calibrated_probability() {
    let path = shipped_phrase_path();
    assert!(path.exists(), "missing {}", path.display());
    let bytes = std::fs::read(&path).unwrap();
    assert!(
        (20_000..=500_000).contains(&bytes.len()),
        "size {}",
        bytes.len()
    );

    let mut session = lean_session(&path, "wake phrase").expect("ORT loads hey_exec.onnx");
    let zeros = vec![0.0f32; CLASSIFIER_WINDOW * EMBED_DIM];
    let out = OnnxWakeScorer::run(
        &mut session,
        &[1, CLASSIFIER_WINDOW, EMBED_DIM],
        zeros,
        "wake phrase",
    )
    .expect("classifier inference");
    assert_eq!(out.len(), 1);
    assert!(
        (0.0..=1.0).contains(&out[0]),
        "invalid probability {}",
        out[0]
    );
}

#[test]
fn shipped_wake_pipeline_wakes_on_hey_exec_and_stays_silent_on_decoys() {
    let Some(dir) = stage_shipped_wake_dir() else {
        return;
    };
    let t0 = Instant::now();
    let mut scorer = OnnxWakeScorer::load(dir.to_str().unwrap()).expect("load 3 ONNX sessions");
    let load_ms = t0.elapsed().as_millis();
    assert!(load_ms < 500, "model load took {load_ms}ms");

    let mut warm = None;
    for _ in 0..40 {
        warm = scorer.score(&[0i16; CHUNK_SAMPLES]).unwrap().or(warm);
    }
    let silence_score = warm.expect("40 chunks warm the pipeline");
    assert!(
        (0.0..0.2).contains(&silence_score),
        "silence scored {silence_score}"
    );

    let wake_fixtures_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/wake");
    if wake_fixtures_dir.is_dir() {
        // Speakers the model never trained on (wake-up-model test split); the v6 model missed every
        // one of them, which was the "works only sometimes" bug.
        for pos in [
            "pos_heldout_libritts_30.wav",
            "pos_heldout_libritts_80.wav",
            "pos_heldout_vctk_50.wav",
        ] {
            let (wakes, shipped) = replay_muted(&dir, &load_fixture(&format!("wake/{pos}")));
            assert_eq!(shipped, 0, "muted detector must never ship audio");
            assert_eq!(wakes.len(), 1, "{pos} expected 1 wake, got {wakes:?}");
            assert!(
                wakes[0] >= f64::from(THRESHOLD),
                "{pos} confidence {}",
                wakes[0]
            );
        }
        for neg in [
            "wake/neg_hey_jarvis.wav",
            "wake/neg_hey_travis.wav",
            "wake/neg_exec_phrase.wav",
            "wake/neg_real_human.wav",
            "tone_bursts.wav",
        ] {
            let (wakes, shipped) = replay_muted(&dir, &load_fixture(neg));
            assert_eq!(shipped, 0);
            assert!(wakes.is_empty(), "{neg} falsely woke: {wakes:?}");
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
}
