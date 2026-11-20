#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Fail-before-fix Rust tests for SL11 transcribe runner: single/multi-part word offset merge,
//! 25 MiB part size enforcement, RAII 0700 temp cleanup, and catalog model refusal (R13).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use exec_domain::cloud_api::{
    MediaProfile, TranscribePartResponse, TranscribeWord, TRANSCRIBE_MAX_PART_BYTES,
};
use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use super::audio_test_support::{future_deadline, ok_fences};
use super::catalog::{self, PersonChips, Saved};
use super::effects_transcribe::{ExtractedAudioPart, TempTranscribeDir, TranscribeEffects};
use super::fences::BoxFuture;
use super::runner_transcribe::{drive_transcribe, TranscribePlan};
use crate::studio::deadline::Deadline;

struct TestDir(PathBuf);
impl TestDir {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!("sl11-tx-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&p).unwrap();
        Self(p)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct FakeTranscribeEffects {
    app_data_dir: PathBuf,
    parts: Vec<(u64, u64, u64, TranscribePartResponse)>,
    host_calls: Mutex<Vec<(String, Value)>>,
    part_keys: Mutex<Vec<String>>,
    observed_temp_dirs: Mutex<Vec<PathBuf>>,
}

impl TranscribeEffects for FakeTranscribeEffects {
    fn host(
        &self,
        op: &'static str,
        args: Value,
        _deadline: Deadline,
    ) -> BoxFuture<'_, Result<Value, ServiceError>> {
        self.host_calls.lock().unwrap().push((op.into(), args));
        Box::pin(async move { Ok(json!({})) })
    }

    fn fail(&self, args: Value, _grace: Deadline) -> BoxFuture<'_, Result<Value, ServiceError>> {
        self.host_calls
            .lock()
            .unwrap()
            .push(("generation.fail".into(), args));
        Box::pin(async move { Ok(json!({})) })
    }

    fn app_data_dir(&self) -> PathBuf {
        self.app_data_dir.clone()
    }

    fn extract_audio_parts(
        &self,
        _hash: String,
        _ext: String,
        _in_ms: u64,
        _duration_ms: u64,
        out_dir: PathBuf,
    ) -> BoxFuture<'_, Result<Vec<ExtractedAudioPart>, ServiceError>> {
        self.observed_temp_dirs
            .lock()
            .unwrap()
            .push(out_dir.clone());
        let specs = self.parts.clone();
        Box::pin(async move {
            let mut extracted = Vec::new();
            for (idx, (offset_ms, dur_ms, byte_len, _)) in specs.into_iter().enumerate() {
                let file = out_dir.join(format!("part-{idx}.wav"));
                let f = std::fs::File::create(&file).unwrap();
                f.set_len(byte_len).unwrap();
                extracted.push(ExtractedAudioPart {
                    file,
                    offset_ms,
                    duration_ms: dur_ms,
                });
            }
            Ok(extracted)
        })
    }

    fn transcribe_part(
        &self,
        wav_path: PathBuf,
        _model: String,
        _language: Option<String>,
        idempotency_key: String,
        _profile: MediaProfile,
    ) -> BoxFuture<'_, Result<TranscribePartResponse, ServiceError>> {
        self.part_keys.lock().unwrap().push(idempotency_key);
        let name = wav_path.file_name().unwrap().to_string_lossy().into_owned();
        let idx: usize = name
            .trim_start_matches("part-")
            .trim_end_matches(".wav")
            .parse()
            .unwrap();
        let reply = self.parts[idx].3.clone();
        Box::pin(async move { Ok(reply) })
    }
}

#[tokio::test]
async fn transcribe_drive_merges_multipart_word_offsets_cleans_0700_temp_dir_and_completes() {
    let temp = TestDir::new();
    let effects = FakeTranscribeEffects {
        app_data_dir: temp.path().to_path_buf(),
        parts: vec![
            (
                0,
                600_000,
                19 * 1024 * 1024,
                TranscribePartResponse {
                    language: "en".into(),
                    duration_s: 600.0,
                    words: vec![
                        TranscribeWord {
                            start_ms: 100,
                            end_ms: 450,
                            text: "First".into(),
                        },
                        TranscribeWord {
                            start_ms: 500,
                            end_ms: 900,
                            text: "part".into(),
                        },
                    ],
                },
            ),
            (
                600_000,
                15_000,
                512 * 1024,
                TranscribePartResponse {
                    language: "en".into(),
                    duration_s: 15.0,
                    words: vec![TranscribeWord {
                        start_ms: 200,
                        end_ms: 700,
                        text: "second.".into(),
                    }],
                },
            ),
        ],
        host_calls: Mutex::new(Vec::new()),
        part_keys: Mutex::new(Vec::new()),
        observed_temp_dirs: Mutex::new(Vec::new()),
    };

    let plan = TranscribePlan {
        hash: "0123456789abcdef0123456789abcdef01234567".into(),
        ext: "mp4".into(),
        in_ms: 0,
        duration_ms: 615_000,
        speed: 1.0,
        model: "openrouter:openai/whisper-large-v3".into(),
        language: Some("en".into()),
    };

    drive_transcribe(
        &ok_fences(),
        &effects,
        "gen_tx_multi",
        future_deadline(),
        &plan,
    )
    .await
    .expect("multipart transcribe must succeed");

    assert_eq!(
        *effects.part_keys.lock().unwrap(),
        vec!["gen_tx_multi".to_owned(), "gen_tx_multi-p1".to_owned()]
    );

    let dirs = effects.observed_temp_dirs.lock().unwrap().clone();
    assert_eq!(dirs.len(), 1);
    assert!(
        !dirs[0].exists(),
        "0700 temp dir must be cleaned up by RAII guard"
    );

    let calls = effects.host_calls.lock().unwrap().clone();
    let complete = calls
        .iter()
        .find(|(op, _)| op == "generation.complete")
        .map(|(_, args)| args)
        .expect("generation.complete must be called");
    assert_eq!(complete["transcribe"]["language"], json!("en"));
    assert_eq!(
        complete["transcribe"]["words"],
        json!([
            {"ms": 100, "dur": 350, "text": "First"},
            {"ms": 500, "dur": 400, "text": "part"},
            {"ms": 600_200, "dur": 500, "text": "second."}
        ])
    );
}

#[tokio::test]
async fn transcribe_drive_refuses_part_exceeding_25_mib_before_gateway_upload() {
    let temp = TestDir::new();
    let effects = FakeTranscribeEffects {
        app_data_dir: temp.path().to_path_buf(),
        parts: vec![(
            0,
            600_000,
            TRANSCRIBE_MAX_PART_BYTES + 2,
            TranscribePartResponse {
                language: "en".into(),
                duration_s: 600.0,
                words: vec![],
            },
        )],
        host_calls: Mutex::new(Vec::new()),
        part_keys: Mutex::new(Vec::new()),
        observed_temp_dirs: Mutex::new(Vec::new()),
    };
    let plan = TranscribePlan {
        hash: "0123456789abcdef0123456789abcdef01234567".into(),
        ext: "wav".into(),
        in_ms: 0,
        duration_ms: 600_000,
        speed: 1.0,
        model: "openrouter:openai/whisper-large-v3".into(),
        language: None,
    };
    let err = drive_transcribe(&ok_fences(), &effects, "gen_big", future_deadline(), &plan)
        .await
        .expect_err("oversize >25 MiB part must fail before upload");
    assert_eq!(err.code, "audio_too_large");
    assert!(effects.part_keys.lock().unwrap().is_empty());
}

#[test]
fn transcribe_catalog_refuses_unavailable_model_without_fallback_and_0700_dir_permissions() {
    let raw = json!({
        "default": "openrouter:openai/whisper-large-v3",
        "models": [{"ref": "openrouter:openai/whisper-large-v3", "max_refs": 0, "params": {}}]
    });
    let parsed = catalog::parse(&raw).unwrap();
    let err = catalog::resolve_for_kind(
        "transcribe",
        &parsed,
        Some("openrouter:missing/whisper-paid"),
        &Saved::default(),
        &PersonChips::default(),
        "create",
        0,
        &Map::new(),
    )
    .err()
    .unwrap();
    assert_eq!(err.code, "model_not_allowed");

    let temp = TestDir::new();
    let guard = TempTranscribeDir::create(temp.path()).unwrap();
    let created_path = guard.path().to_path_buf();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&created_path)
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o700);
    }
    drop(guard);
    assert!(!created_path.exists());
}
