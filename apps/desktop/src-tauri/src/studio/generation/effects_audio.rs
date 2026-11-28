//! Live audio generation effects implementation (SL10).
#[path = "effects_audio_contract.rs"]
mod contract;

use std::fs::File;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD, Engine};
use exec_domain::cloud_api::{MediaProfile, Request, StreamFailure, StreamOutcome};
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::effects::{Effects, LiveEffects};
use super::errors::audio_post_failure;
use super::fences::{BoxFuture, Fences};
use super::job::{GenerationJob, AUDIO_JOB_DEADLINE};
use crate::studio::{
    deadline::Deadline,
    generated_audio::{self, AudioKind},
    host::errors,
    manifest::{Media, MediaKind, AUDIO_MAX_BYTES},
    media_stream::{self, StreamMeta},
    video::{
        commands::{media::remember_and_derive_audio, probe::probe_file},
        derive::ProbeFacts,
    },
};
pub(super) use contract::{
    audio_ext_for_content_type, build_library_media, AudioEffects, StagingGuard,
};

const MAX_VOICE_REF_BYTES: u64 = 5 * 1024 * 1024;

fn audio_timeout() -> ServiceError {
    ServiceError::new("timeout", "The audio request timed out.", false)
}

pub(super) struct LiveAudioEffects {
    pub(super) job: Arc<GenerationJob>,
    pub(super) library_kind: Option<AudioKind>,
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
        let dir = self.job.state.app_data_dir.join("video-tmp");
        let _ = std::fs::create_dir_all(&dir);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
        }
        dir
    }

    fn stream_audio<'a>(
        &'a self,
        fences: &'a Fences,
        body: Value,
        idempotency_key: String,
        profile: MediaProfile,
        staging_path: PathBuf,
    ) -> BoxFuture<'a, Result<StreamOutcome, StreamFailure>> {
        Box::pin(async move {
            if let Some(parent) = staging_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let idempotency_key = self.job.provider_key.clone().unwrap_or(idempotency_key);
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
            let gate = || async move { fences.check_at(deadline).await };
            let dispatched = Arc::new(AtomicBool::new(false));
            let sent_flag = dispatched.clone();
            let local = || {
                fences.check_local_at(deadline)?;
                // Retain as soon as the paid request passes its dispatch gate so tab close or
                // agent turn completion mid-stream never aborts or discards paid audio.
                fences.retain_paid();
                sent_flag.store(true, Ordering::Release);
                Ok(())
            };
            let state = self.job.state.clone();
            let local_epoch = self.job.grant.local_epoch;
            let cancel = self.job.cancel.clone();
            let mut file: Option<File> = None;
            let fut = crate::cloud_api::send_scoped_gated_stream(
                &self.job.state.app,
                local_epoch,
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
                move || {
                    deadline.remaining(AUDIO_JOB_DEADLINE)?;
                    if cancel.is_cancelled() {
                        return Err(ServiceError::new(
                            "cancelled",
                            "Generation was stopped.",
                            false,
                        ));
                    }
                    state.require_epoch(local_epoch)
                },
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
                self.job.cancel.clone(),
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

    fn save_to_library(&self, staging_path: PathBuf, meta: StreamMeta) -> BoxFuture<'_, ()> {
        let Some(kind) = self.library_kind else {
            return Box::pin(async {});
        };
        let state = self.job.state.clone();
        let grant = self.job.grant.clone();
        let deadline = self.job.deadline;
        let hold = self.job.hold.clone();
        Box::pin(async move {
            let inner = state.clone();
            let result = state
                .blocking(deadline, AUDIO_JOB_DEADLINE, move || {
                    let _hold = hold;
                    inner.require_epoch(grant.local_epoch)?;
                    let scope = generated_audio::scope(&inner, &grant)?;
                    let media = build_library_media(&staging_path, &meta)?;
                    generated_audio::save(&scope, kind, &staging_path, &media, || {
                        inner.require_epoch(grant.local_epoch)
                    })
                })
                .await;
            if let Err(error) = result {
                tracing::warn!(target: "studio", code = %error.code, "generated audio library write failed");
            }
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
        remember_and_derive_audio(&self.job.state, &self.job.project, media)
    }
}
