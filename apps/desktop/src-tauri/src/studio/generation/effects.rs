//! The private effect seam (contracts 13.6). `Effects` makes the existing runner testable with
//! fakes; `LiveEffects` is that same runner behind it. `post` runs the scoped request with the
//! job's full gate and local fences under the original absolute deadline; `fail` uses
//! `settle_failure`, which checks full authority before the send and after settlement.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD, Engine};
use exec_domain::cloud_api::{ImageProfile, Request};
use exec_domain::lifecycle_switch;
use exec_domain::reliability::ServiceError;
use serde_json::Value;

use super::errors::post_failure;
use super::fences::BoxFuture;
use super::job::{GenerationJob, JOB_DEADLINE};
use super::outputs::{self, Output, Response};
use super::outputs_binary;
use crate::studio::{
    deadline::Deadline,
    host::errors,
    manifest::Media,
    media_files, raster,
    retained_file_call::{dispatch_owned_call, OwnedHostCall},
};

const MAX_REFERENCE_BYTES: u64 = 8 * 1024 * 1024;

/// Contracts 13.6: the live post owns the SAME scoped request future (bearer, gate, send and
/// response waits) under the job's original ABSOLUTE deadline, so a slow bearer refresh cannot
/// extend it past the relative `ImageProfile` duration. An elapsed deadline drops the future: a
/// refresh that has not reached the send sends nothing; a timeout after dispatch is a possibly
/// charged unknown result (non-retryable, no cost invented) and is never retried.
pub(super) async fn post_under_deadline<T>(
    deadline: Deadline,
    scoped: impl std::future::Future<Output = Result<T, ServiceError>>,
) -> Result<T, ServiceError> {
    let remaining = deadline
        .remaining(JOB_DEADLINE)
        .map_err(|_| image_timeout())?;
    tokio::time::timeout(remaining, scoped)
        .await
        .map_err(|_| image_timeout())?
}

fn image_timeout() -> ServiceError {
    ServiceError::new("timeout", "The image request timed out.", false)
}

pub(super) trait Effects: Send + Sync {
    /// Success-path Host write through the shared accepted-call owner and full fences.
    fn host(
        &self,
        op: &'static str,
        args: Value,
        deadline: Deadline,
    ) -> BoxFuture<'_, Result<Value, ServiceError>>;
    /// Failure write through the separate baseline-preserving `settle_failure` entry.
    fn fail(&self, args: Value, grace: Deadline) -> BoxFuture<'_, Result<Value, ServiceError>>;
    fn read_refs(
        &self,
        refs: Vec<(String, String)>,
    ) -> BoxFuture<'_, Result<Vec<Value>, ServiceError>>;
    /// The single paid POST. Called at most once per generation.
    fn post(
        &self,
        body: Value,
        idempotency_key: String,
        profile: ImageProfile,
    ) -> BoxFuture<'_, Result<Response, ServiceError>>;
    fn decode(
        &self,
        response: Response,
        count: usize,
    ) -> BoxFuture<'_, Result<Vec<Output>, ServiceError>>;
    fn install(&self, output: Output) -> BoxFuture<'_, Result<Media, ServiceError>>;
    fn remember(&self, media: Media) -> Result<(), ServiceError>;
}

/// The live effects. Every future holds an `Arc<GenerationJob>`, hence the slot and memory
/// hold, until its work (and any blocking closure it started) ends.
pub(super) struct LiveEffects {
    pub(super) job: Arc<GenerationJob>,
}

impl Effects for LiveEffects {
    fn host(
        &self,
        op: &'static str,
        mut args: Value,
        deadline: Deadline,
    ) -> BoxFuture<'_, Result<Value, ServiceError>> {
        Box::pin(async move {
            let job = &self.job;
            args["projectId"] = Value::String(job.project.id.clone());
            let call = OwnedHostCall {
                project: job.project.clone(),
                connection: job.connection.clone(),
                blobs: job.state.blobs.clone(),
                io: job.state.io.clone(),
                deadline,
                request_id: job.state.host.next_request_id()?,
            };
            let fences = job.fences.clone();
            let owner = (job.hold.clone(), job.state.host.owned_lease());
            let value = dispatch_owned_call(call, op, args, owner, || {
                let fences = fences.clone();
                async move { fences.check_at(deadline).await }
            })
            .await?;
            fences.check_at(deadline).await?;
            if op.starts_with("generation.") {
                job.state.generations.notify_changed();
            }
            Ok(value)
        })
    }

    fn fail(&self, args: Value, grace: Deadline) -> BoxFuture<'_, Result<Value, ServiceError>> {
        Box::pin(async move { self.job.settle(args, grace).await })
    }

    fn read_refs(
        &self,
        refs: Vec<(String, String)>,
    ) -> BoxFuture<'_, Result<Vec<Value>, ServiceError>> {
        Box::pin(async move {
            let remaining = self
                .job
                .deadline
                .remaining(JOB_DEADLINE)
                .map_err(|_| image_timeout())?;
            let _permit = tokio::time::timeout(remaining, raster::TRANSCODE_PERMITS.acquire())
                .await
                .map_err(|_| image_timeout())?
                .map_err(|_| errors::unavailable())?;
            self.job
                .blocking(move |job| {
                    let mut encoded = Vec::with_capacity(refs.len());
                    for (hash, ext) in &refs {
                        job.check_local()?;
                        let media = job.state.media.resolve(&job.project, hash, ext)?;
                        let bytes = media.read_all()?;
                        let (payload, mime) = if (bytes.len() as u64) <= MAX_REFERENCE_BYTES {
                            (bytes, media.mime)
                        } else {
                            raster::downscale_reference(&bytes, MAX_REFERENCE_BYTES as usize)?
                        };
                        encoded.push(
                            serde_json::json!({"media_type":mime,"b64":STANDARD.encode(&payload)}),
                        );
                    }
                    Ok(encoded)
                })
                .await
        })
    }

    fn post(
        &self,
        body: Value,
        idempotency_key: String,
        profile: ImageProfile,
    ) -> BoxFuture<'_, Result<Response, ServiceError>> {
        Box::pin(async move {
            let idempotency_key = self.job.provider_key.clone().unwrap_or(idempotency_key);
            let mut headers = vec![("Idempotency-Key", idempotency_key)];
            if lifecycle_switch::enabled(lifecycle_switch::MEDIA_STREAM) {
                headers.push(("Accept", outputs_binary::MEDIA_TYPE.to_owned()));
            }
            let request = Request::post(&["v1", "media", "images"], &body)?
                .with_headers(&headers)
                .with_image_profile(profile)?;
            drop(body);
            // The full async gate runs after the bearer, and the synchronous local fences run at
            // dispatch, both at the ORIGINAL job deadline. Each owns its Arc clone.
            let deadline = self.job.deadline;
            let gate = {
                let fences = self.job.fences.clone();
                move || async move { fences.check_at(deadline).await }
            };
            // Set only after the last fence passed, immediately before the send.
            let dispatched = Arc::new(AtomicBool::new(false));
            let local = {
                let fences = self.job.fences.clone();
                let dispatched = dispatched.clone();
                move || {
                    fences.check_local_at(deadline)?;
                    dispatched.store(true, Ordering::Release);
                    Ok(())
                }
            };
            let result = post_under_deadline(
                deadline,
                crate::cloud_api::send_scoped_gated_bytes(
                    &self.job.state.app,
                    self.job.grant.local_epoch,
                    gate,
                    local,
                    request,
                ),
            )
            .await;
            result
                .and_then(outputs_binary::parse_reply)
                .map_err(|error| post_failure(error, dispatched.load(Ordering::Acquire)))
        })
    }

    fn decode(
        &self,
        response: Response,
        count: usize,
    ) -> BoxFuture<'_, Result<Vec<Output>, ServiceError>> {
        Box::pin(async move {
            self.job
                .blocking(move |_| outputs::decode_all(response, count))
                .await
        })
    }

    fn install(&self, output: Output) -> BoxFuture<'_, Result<Media, ServiceError>> {
        Box::pin(async move {
            self.job
                .blocking(move |job| {
                    media_files::install_generated(&job.project, &output.bytes, || {
                        job.check_local()
                    })
                })
                .await
        })
    }

    fn remember(&self, media: Media) -> Result<(), ServiceError> {
        self.job
            .project
            .media
            .lock()
            .map_err(|_| errors::unavailable())?
            .insert(media.hash.clone(), media);
        Ok(())
    }
}
