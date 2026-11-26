//! Live transcribe effects (`exec-media audio-extract` + streaming multipart upload) and RAII `0700` temp dir (SL11).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use exec_domain::cloud_api::{MediaProfile, TranscribePartRequest, TranscribePartResponse};
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::effects::{Effects, LiveEffects};
use super::errors::transcribe_post_failure;
use super::fences::BoxFuture;
use super::job::{GenerationJob, AUDIO_JOB_DEADLINE};
use crate::studio::{
    deadline::Deadline,
    host::errors,
    video::{
        helper::{resolve_helper_binary, run_helper, HelperConfig, HelperMode},
        job::cancel::CancelToken,
    },
};

#[path = "effects_transcribe_cancel.rs"]
mod cancel;
use cancel::{map_extract_error, spawn_helper_cancel_watcher, transcribe_timeout};

const PART_DURATION_MS: u64 = 600_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ExtractedAudioPart {
    pub(crate) file: PathBuf,
    pub(crate) offset_ms: u64,
    pub(crate) duration_ms: u64,
}

pub(crate) struct TempTranscribeDir(PathBuf);

impl TempTranscribeDir {
    pub(crate) fn create(app_data_dir: &Path) -> Result<Self, ServiceError> {
        let parent = app_data_dir.join("video-tmp");
        std::fs::create_dir_all(&parent).map_err(|_| errors::unavailable())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
            let _ = std::fs::set_permissions(&parent, std::fs::Permissions::from_mode(0o700));
            let dir = parent.join(format!("transcribe-out-{}", uuid::Uuid::new_v4()));
            std::fs::DirBuilder::new()
                .mode(0o700)
                .create(&dir)
                .and_then(|()| {
                    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))
                })
                .map_err(|_| errors::unavailable())?;
            Ok(Self(dir))
        }
        #[cfg(not(unix))]
        {
            let dir = parent.join(format!("transcribe-out-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&dir).map_err(|_| errors::unavailable())?;
            Ok(Self(dir))
        }
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempTranscribeDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(crate) trait TranscribeEffects: Send + Sync {
    fn host(
        &self,
        op: &'static str,
        args: Value,
        deadline: Deadline,
    ) -> BoxFuture<'_, Result<Value, ServiceError>>;

    fn fail(&self, args: Value, grace: Deadline) -> BoxFuture<'_, Result<Value, ServiceError>>;

    fn app_data_dir(&self) -> PathBuf;

    fn extract_audio_parts(
        &self,
        hash: String,
        ext: String,
        in_ms: u64,
        duration_ms: u64,
        out_dir: PathBuf,
    ) -> BoxFuture<'_, Result<Vec<ExtractedAudioPart>, ServiceError>>;

    fn transcribe_part(
        &self,
        wav_path: PathBuf,
        model: String,
        language: Option<String>,
        idempotency_key: String,
        profile: MediaProfile,
    ) -> BoxFuture<'_, Result<TranscribePartResponse, ServiceError>>;
}

pub(super) struct LiveTranscribeEffects {
    pub(super) job: Arc<GenerationJob>,
}

impl TranscribeEffects for LiveTranscribeEffects {
    fn host(
        &self,
        op: &'static str,
        args: Value,
        deadline: Deadline,
    ) -> BoxFuture<'_, Result<Value, ServiceError>> {
        let job = self.job.clone();
        Box::pin(async move { LiveEffects { job }.host(op, args, deadline).await })
    }

    fn fail(&self, args: Value, grace: Deadline) -> BoxFuture<'_, Result<Value, ServiceError>> {
        Box::pin(async move { self.job.settle(args, grace).await })
    }

    fn app_data_dir(&self) -> PathBuf {
        self.job.state.app_data_dir.clone()
    }

    fn extract_audio_parts(
        &self,
        hash: String,
        ext: String,
        in_ms: u64,
        duration_ms: u64,
        out_dir: PathBuf,
    ) -> BoxFuture<'_, Result<Vec<ExtractedAudioPart>, ServiceError>> {
        Box::pin(async move {
            let blob_path = self
                .job
                .blocking(move |job| {
                    job.state
                        .media
                        .resolve_media_path(&job.project, &hash, &ext)
                })
                .await?;
            let executable = resolve_helper_binary().map_err(|_| errors::unavailable())?;
            let blob_parent = blob_path.parent().ok_or_else(errors::unavailable)?;
            let out_wav = out_dir.join("audio.wav");
            let mut req = json!({
                "v": 1,
                "roots": [blob_parent.to_string_lossy()],
                "outDir": out_dir.to_string_lossy(),
                "path": blob_path.to_string_lossy(),
                "out": out_wav.to_string_lossy(),
                "partDurationMs": PART_DURATION_MS,
            });
            if in_ms > 0 {
                req["startMs"] = json!(in_ms);
            }
            if duration_ms > 0 && duration_ms <= PART_DURATION_MS {
                req["durationMs"] = json!(duration_ms);
            }
            let remaining = self
                .job
                .deadline
                .remaining(AUDIO_JOB_DEADLINE)
                .map_err(|_| transcribe_timeout())?;
            let mut config = HelperConfig::new(executable, self.job.state.app_data_dir.clone());
            config.deadline_override = Some(remaining);
            let helper_cancel = CancelToken::new();
            let _watcher =
                spawn_helper_cancel_watcher(self.job.clone(), remaining, helper_cancel.clone());
            let job_id = format!("tx-{}", uuid::Uuid::new_v4());
            let ok = run_helper(
                &config,
                &job_id,
                HelperMode::AudioExtract,
                req,
                helper_cancel,
                |_| {},
            )
            .await
            .map_err(|err| map_extract_error(&self.job, err))?;
            parse_extracted_parts(&ok.result, &out_wav, duration_ms)
        })
    }

    fn transcribe_part(
        &self,
        wav_path: PathBuf,
        model: String,
        language: Option<String>,
        idempotency_key: String,
        profile: MediaProfile,
    ) -> BoxFuture<'_, Result<TranscribePartResponse, ServiceError>> {
        Box::pin(async move {
            let deadline = self.job.deadline;
            let remaining = deadline
                .remaining(AUDIO_JOB_DEADLINE)
                .map_err(|_| ServiceError::new("timeout", "Transcription timed out.", false))?;
            let gate_fences = self.job.fences.clone();
            let gate = move || async move { gate_fences.check_at(deadline).await };
            let dispatched = Arc::new(AtomicBool::new(false));
            let (local_fences, sent_flag) = (self.job.fences.clone(), dispatched.clone());
            let local = move || {
                local_fences.check_local_at(deadline)?;
                sent_flag.store(true, Ordering::Release);
                Ok(())
            };
            let fut = crate::cloud_api::send_scoped_transcribe_part(
                &self.job.state.app,
                self.job.grant.local_epoch,
                gate,
                local,
                TranscribePartRequest {
                    wav_path: &wav_path,
                    model: &model,
                    language: language.as_deref(),
                    idempotency_key: &idempotency_key,
                    profile,
                },
            );
            let outcome = tokio::time::timeout(remaining.max(Duration::from_millis(50)), fut)
                .await
                .map_err(|_| transcribe_timeout())?;
            let sent = dispatched.load(Ordering::Acquire);
            outcome.map_err(|err| transcribe_post_failure(err, sent))
        })
    }
}

fn parse_extracted_parts(
    result: &Value,
    fallback_wav: &Path,
    fallback_dur_ms: u64,
) -> Result<Vec<ExtractedAudioPart>, ServiceError> {
    if let Some(arr) = result.get("parts").and_then(Value::as_array) {
        if !arr.is_empty() {
            let mut out = Vec::with_capacity(arr.len());
            for item in arr {
                let file = item
                    .get("file")
                    .and_then(Value::as_str)
                    .ok_or_else(errors::unavailable)?;
                let offset_ms = item.get("offsetMs").and_then(Value::as_u64).unwrap_or(0);
                let duration_ms = item
                    .get("durationMs")
                    .and_then(Value::as_u64)
                    .unwrap_or(fallback_dur_ms);
                out.push(ExtractedAudioPart {
                    file: PathBuf::from(file),
                    offset_ms,
                    duration_ms,
                });
            }
            return Ok(out);
        }
    }
    Ok(vec![ExtractedAudioPart {
        file: fallback_wav.to_path_buf(),
        offset_ms: 0,
        duration_ms: fallback_dur_ms,
    }])
}
