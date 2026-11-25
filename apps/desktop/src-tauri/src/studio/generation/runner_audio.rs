//! Audio generation runner (`music`, `voice`, `sfx`) (SL10).
//!
//! Streams audio directly to a staging `.part` file, hashes and installs into `media/<hh>/<sha1>.<ext>`
//! via `install_stream_with_cap` BEFORE marking complete, probes duration via `exec-media probe`,
//! enqueues `peaks-v1`, and applies Spike S3 non-destructive `trimOutMs` + `fadeOutMs` when a model
//! returns audio longer than a requested `length_s` (never issuing a second paid call).

use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_domain::cloud_api::MediaProfile;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use super::effects_audio::{
    audio_ext_for_content_type, AudioEffects, LiveAudioEffects, StagingGuard,
};
use super::fences::Fences;
use super::job::{GenerationJob, AUDIO_JOB_DEADLINE};
use crate::studio::{
    deadline::Deadline, host::errors, manifest::MediaKind, media_stream::StreamMeta,
};

const FAILURE_GRACE: Duration = Duration::from_secs(10);
const MIN_AUDIO_DURATION_MS: u64 = 200;
const TRIM_SLACK_MS: u64 = 1_500;

pub(crate) struct AudioPlan {
    pub(crate) kind: String,
    pub(crate) prompt: Option<String>,
    pub(crate) text: Option<String>,
    pub(crate) model: String,
    pub(crate) params: Map<String, Value>,
    pub(crate) requested_length_s: Option<u64>,
    pub(crate) refs: Vec<(String, String)>,
}

#[derive(Default)]
pub(super) struct AudioSettlement {
    pub(super) cost_usd: Option<String>,
    pub(super) job_id: Option<String>,
}

pub(crate) async fn run(job: Arc<GenerationJob>, plan: AudioPlan) {
    let effects = LiveAudioEffects {
        job: job.clone(),
        library_kind: crate::studio::generated_audio::AudioKind::parse(&plan.kind),
    };
    let mut settlement = AudioSettlement::default();
    if let Err(error) = drive_audio(
        &job.fences,
        &effects,
        &job.id,
        job.deadline,
        &plan,
        &mut settlement,
    )
    .await
    {
        settle_audio_failed(&effects, &job.id, &error, settlement).await;
    }
    job.state.generations.notify_changed();
}

pub(super) async fn drive_audio(
    fences: &Fences,
    effects: &dyn AudioEffects,
    id: &str,
    deadline: Deadline,
    plan: &AudioPlan,
    settlement: &mut AudioSettlement,
) -> Result<(), ServiceError> {
    effects
        .host(
            "generation.progress",
            json!({"generationId": id, "done": 0}),
            deadline,
        )
        .await?;
    fences.check_at(deadline).await?;

    let references = if plan.refs.is_empty() {
        Vec::new()
    } else {
        effects.read_audio_refs(plan.refs.clone()).await?
    };

    let mut body = json!({
        "kind": plan.kind,
        "model": plan.model,
    });
    if plan.kind == "voice" {
        if let Some(text) = &plan.text {
            body["text"] = json!(text);
        }
        if !references.is_empty() {
            body["input_references"] = Value::Array(references);
        }
    } else if let Some(prompt) = &plan.prompt {
        body["prompt"] = json!(prompt);
    }
    if !plan.params.is_empty() {
        body["params"] = Value::Object(plan.params.clone());
    }

    fences.check_at(deadline).await?;
    let profile = MediaProfile::audio_within(deadline.remaining(AUDIO_JOB_DEADLINE)?)?;

    let staging_path = effects.staging_dir().join(format!(
        ".gen-{}-{}.part",
        id,
        uuid::Uuid::new_v4().simple()
    ));
    let mut guard = StagingGuard::new(staging_path.clone());

    let streamed = effects
        .stream_audio(fences, body, id.to_owned(), profile, staging_path.clone())
        .await;

    let outcome = match streamed {
        Ok(outcome) => {
            fences.retain_paid();
            outcome
        }
        Err(failure) => {
            if failure.generation_id.is_some() {
                fences.retain_paid();
            }
            settlement.job_id = failure.generation_id;
            return Err(failure.error);
        }
    };
    settlement.job_id = outcome.generation_id.clone();
    settlement.cost_usd = outcome.cost_usd.clone();

    let ext = audio_ext_for_content_type(&outcome.content_type)?;
    // exec-media identifies the container from the file extension and rejects a bare `.part`
    // file as corrupt, so the streamed bytes take their real extension before the probe.
    let typed_path = staging_path.with_extension(ext);
    std::fs::rename(&staging_path, &typed_path).map_err(|_| errors::unavailable())?;
    guard.path = typed_path.clone();
    let staging_path = typed_path;
    let probe = effects
        .probe_staged(staging_path.clone(), outcome.bytes_written)
        .await?;
    if probe.kind != MediaKind::Audio || probe.duration_ms < MIN_AUDIO_DURATION_MS {
        return Err(ServiceError::new(
            "invalid_audio_response",
            "The audio service returned an unreadable file. Try again.",
            false,
        ));
    }

    // Spike S3 trim fallback: when a shorter length_s was requested than probed duration,
    // record non-destructive trimOutMs + fadeOutMs instead of making a second paid call.
    let (trim_out_ms, fade_out_ms) =
        compute_trim_fallback(plan.requested_length_s, probe.duration_ms);

    let meta = StreamMeta {
        ext: ext.to_owned(),
        source: "generated".into(),
        width: 0,
        height: 0,
        duration_ms: Some(probe.duration_ms),
        fps: None,
        has_audio: Some(true),
        codec: probe.acodec.clone().or_else(|| Some(ext.to_owned())),
        rotation: None,
        vfr: None,
        bitrate_kbps: probe.bitrate_kbps,
    };
    // Persist paid audio into the user's durable library even if the originating draft closed.
    effects
        .save_to_library(staging_path.clone(), meta.clone())
        .await;
    fences.check_at(deadline).await?;
    let media = effects.install_staged(staging_path, meta).await?;
    drop(guard); // Deletes the staging `.part` file now that final CAS blob is published.

    let mut reg_args = json!({
        "kind": "audio",
        "hash": media.hash,
        "ext": media.ext,
        "mime": media.mime,
        "bytes": media.bytes,
        "width": 0,
        "height": 0,
        "source": media.source,
        "durationMs": probe.duration_ms,
        "hasAudio": true,
    });
    if let Some(codec) = &media.codec {
        reg_args["codec"] = json!(codec);
    }
    if let Some(kbps) = media.bitrate_kbps {
        reg_args["bitrateKbps"] = json!(kbps);
    }
    let registered = effects.host("media.register", reg_args, deadline).await?;
    if registered
        .as_object()
        .is_none_or(|object| !object.is_empty())
    {
        return Err(errors::unavailable());
    }
    effects.remember_and_derive(media.clone())?;

    fences.check_at(deadline).await?;
    effects
        .host(
            "generation.progress",
            json!({"generationId": id, "done": 1}),
            deadline,
        )
        .await?;

    let mut out_obj = json!({
        "kind": "audio",
        "hash": media.hash,
        "ext": media.ext,
        "durationMs": probe.duration_ms,
    });
    if let Some(trim_ms) = trim_out_ms {
        out_obj["trimOutMs"] = json!(trim_ms);
    }
    if let Some(fade_ms) = fade_out_ms {
        out_obj["fadeOutMs"] = json!(fade_ms);
    }
    let mut complete = json!({
        "generationId": id,
        "outputs": [out_obj],
    });
    if let Some(cost) = settlement.cost_usd.as_deref() {
        complete["costUsd"] = json!(cost);
    }
    effects
        .host("generation.complete", complete, deadline)
        .await?;
    Ok(())
}

fn compute_trim_fallback(
    requested_length_s: Option<u64>,
    duration_ms: u64,
) -> (Option<u64>, Option<u64>) {
    let Some(req_s) = requested_length_s.filter(|s| *s > 0) else {
        return (None, None);
    };
    let req_ms = req_s.saturating_mul(1000);
    if duration_ms > req_ms.saturating_add(TRIM_SLACK_MS) {
        let fade = 1_000_u64.min(req_ms / 4).max(100);
        (Some(req_ms), Some(fade))
    } else {
        (None, None)
    }
}

async fn settle_audio_failed(
    effects: &dyn AudioEffects,
    id: &str,
    error: &ServiceError,
    settlement: AudioSettlement,
) {
    let mut args = json!({
        "generationId": id,
        "code": error.code,
        "message": error.message,
    });
    if let Some(cost) = settlement.cost_usd {
        args["costUsd"] = json!(cost);
    }
    if let Some(job_id) = settlement.job_id {
        args["jobId"] = json!(job_id);
    }
    let _ = effects
        .fail(args, Deadline(Instant::now() + FAILURE_GRACE))
        .await;
}
