//! Live audio generation effects implementation (SL10).
#[path = "effects_audio_contract.rs"]
mod contract;

use std::collections::HashSet;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD, Engine};
use exec_domain::cloud_api::{MediaProfile, Request, StreamFailure, StreamOutcome};
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::effects::{Effects, LiveEffects};
use super::errors::audio_post_failure;
use super::fences::BoxFuture;
use super::job::{GenerationJob, AUDIO_JOB_DEADLINE};
use crate::studio::{
    deadline::Deadline,
    host::errors,
    manifest::{Media, MediaKind, AUDIO_MAX_BYTES},
    media_stream::{self, StreamMeta},
    video::{
        commands::probe::probe_file,
        derive::{cache_cap_from_mb, derived_root, DeriveJob, DeriveRecipe, ProbeFacts},
        job::cancel::CancelToken,
    },
};
pub(super) use contract::{audio_ext_for_content_type, AudioEffects, StagingGuard};

const MAX_VOICE_REF_BYTES: u64 = 5 * 1024 * 1024;

fn audio_timeout() -> ServiceError {
    ServiceError::new("timeout", "The audio request timed out.", false)
}

pub(super) struct LiveAudioEffects {
    pub(super) job: Arc<GenerationJob>,
}

impl AudioEffects for LiveAudioEffects {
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

    fn read_audio_refs(
        &self,
        refs: Vec<(String, String)>,
    ) -> BoxFuture<'_, Result<Vec<Value>, ServiceError>> {
        Box::pin(async move {
            self.job
                .blocking(move |job| {
                    let mut encoded = Vec::with_capacity(refs.len());
                    for (hash, ext) in &refs {
                        job.check_local()?;
                        let media = job.state.media.resolve(&job.project, hash, ext)?;
                        let bytes = media.read_all()?;
                        if (bytes.len() as u64) > MAX_VOICE_REF_BYTES {
                            return Err(errors::too_large());
                        }
                        encoded.push(
                            json!({"media_type": media.mime, "b64": STANDARD.encode(&bytes)}),
                        );
                    }
                    Ok(encoded)
                })
                .await
        })
    }

    fn staging_dir(&self) -> PathBuf {
        self.job.project.directory.join("media")
    }

    fn stream_audio(
        &self,
        body: Value,
        idempotency_key: String,
        profile: MediaProfile,
        staging_path: PathBuf,
    ) -> BoxFuture<'_, Result<StreamOutcome, StreamFailure>> {
        Box::pin(async move {
            if let Some(parent) = staging_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let headers = [("Idempotency-Key", idempotency_key)];
            let request = Request::post(&["v1", "media", "audio"], &body)
                .map(|r| r.with_headers(&headers))
                .and_then(|r| r.with_media_profile(profile))
                .map_err(|error| StreamFailure {
                    error,
                    generation_id: None,
                })?;
            drop(body);
            let deadline = self.job.deadline;
            let remaining = deadline
                .remaining(AUDIO_JOB_DEADLINE)
                .map_err(|_| StreamFailure {
                    error: audio_timeout(),
                    generation_id: None,
                })?;
            let gate_fences = self.job.fences.clone();
            let gate = move || async move { gate_fences.check_at(deadline).await };
            let dispatched = Arc::new(AtomicBool::new(false));
            let (local_fences, sent_flag) = (self.job.fences.clone(), dispatched.clone());
            let local = move || {
                local_fences.check_local_at(deadline)?;
                sent_flag.store(true, Ordering::Release);
                Ok(())
            };
            let chunk_fences = self.job.fences.clone();
            let mut file: Option<File> = None;
            let fut = crate::cloud_api::send_scoped_gated_stream(
                &self.job.state.app,
                self.job.grant.local_epoch,
                gate,
                local,
                request,
                move |chunk| {
                    if file.is_none() {
                        file = Some(
                            File::create_new(&staging_path).map_err(|_| errors::unavailable())?,
                        );
                    }
                    file.as_mut()
                        .ok_or_else(errors::unavailable)?
                        .write_all(chunk)
                        .map_err(|_| errors::unavailable())
                },
                move || chunk_fences.check_local_at(deadline),
            );
            let outcome =
                tokio::time::timeout(remaining, fut)
                    .await
                    .map_err(|_| StreamFailure {
                        error: audio_timeout(),
                        generation_id: None,
                    })?;
            let sent = dispatched.load(Ordering::Acquire);
            outcome.map_err(|f| StreamFailure {
                error: audio_post_failure(f.error, sent),
                generation_id: f.generation_id,
            })
        })
    }

    fn probe_staged(
        &self,
        staging_path: PathBuf,
        bytes: u64,
    ) -> BoxFuture<'_, Result<ProbeFacts, ServiceError>> {
        Box::pin(async move {
            let parent = staging_path
                .parent()
                .ok_or_else(errors::unavailable)?
                .canonicalize()
                .map_err(|_| errors::unavailable())?;
            let canonical = parent.join(staging_path.file_name().ok_or_else(errors::unavailable)?);
            probe_file(
                &self.job.state.app_data_dir,
                &parent,
                &canonical,
                bytes,
                CancelToken::new(),
            )
            .await
            .map_err(|_| {
                ServiceError::new(
                    "invalid_audio_response",
                    "The audio service returned an unreadable file. Try again.",
                    false,
                )
            })
        })
    }

    fn install_staged(
        &self,
        staging_path: PathBuf,
        meta: StreamMeta,
    ) -> BoxFuture<'_, Result<Media, ServiceError>> {
        Box::pin(async move {
            self.job
                .blocking(move |job| {
                    media_stream::install_stream_with_cap(
                        &job.project,
                        &staging_path,
                        MediaKind::Audio,
                        meta,
                        AUDIO_MAX_BYTES,
                        || job.check_local(),
                    )
                })
                .await
        })
    }

    fn remember_and_derive(&self, media: Media) -> Result<(), ServiceError> {
        let referenced: HashSet<String> = {
            let mut table = self
                .job
                .project
                .media
                .lock()
                .map_err(|_| errors::unavailable())?;
            table.insert(media.hash.clone(), media.clone());
            table.keys().cloned().collect()
        };
        let blob_path = self
            .job
            .project
            .directory
            .join("media")
            .join(&media.hash[..2])
            .join(format!("{}.{}", media.hash, media.ext));
        let cap_bytes = cache_cap_from_mb(read_cache_cap_mb(&self.job.state.app_data_dir));
        self.job.state.derive.enqueue(DeriveJob {
            project_id: self.job.project.id.clone(),
            derived_root: derived_root(&self.job.project.directory),
            source_path: blob_path,
            hash: media.hash,
            recipe: DeriveRecipe::PeaksV1,
            cap_bytes,
            referenced_hashes: referenced,
        });
        Ok(())
    }
}

fn read_cache_cap_mb(app_data_dir: &Path) -> Option<u64> {
    let raw = std::fs::read_to_string(app_data_dir.join("studio-video-settings.json")).ok()?;
    serde_json::from_str::<Value>(&raw)
        .ok()?
        .get("studio_video_cache_mb")?
        .as_u64()
}
