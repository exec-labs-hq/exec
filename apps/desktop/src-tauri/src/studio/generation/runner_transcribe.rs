//! Shared generation runner for `kind: transcribe` (SL11): extracts 16 kHz mono WAV parts in an
//! RAII `0700` dir, checks `< 25 MiB` per part, streams multipart to `/v1/media/transcribe`, and merges word offsets.

use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_domain::cloud_api::{MediaProfile, TRANSCRIBE_MAX_PART_BYTES};
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::catalog::Resolved;
use super::effects_transcribe::{LiveTranscribeEffects, TempTranscribeDir, TranscribeEffects};
use super::fences::Fences;
use super::job::{GenerationJob, JobKind, AUDIO_JOB_DEADLINE};
use super::request::Parsed;
use super::runner::{self, Plan};
use super::runner_audio::{self, AudioPlan};
use crate::studio::{deadline::Deadline, host::errors};

const FAILURE_GRACE: Duration = Duration::from_secs(10);
const MAX_CAPTION_WORDS: usize = 4_000;

#[derive(Clone, Debug)]
pub(crate) struct TranscribePlan {
    pub(crate) hash: String,
    pub(crate) ext: String,
    pub(crate) in_ms: u64,
    pub(crate) duration_ms: u64,
    pub(crate) speed: f64,
    pub(crate) model: String,
    pub(crate) language: Option<String>,
}

pub(crate) fn plan_from_begin_reply(
    reply: &Value,
    model: String,
    fallback_lang: Option<String>,
) -> Result<TranscribePlan, ServiceError> {
    let src = reply
        .get("transcribeSource")
        .and_then(Value::as_object)
        .ok_or_else(errors::unavailable)?;
    let hash = src
        .get("hash")
        .and_then(Value::as_str)
        .ok_or_else(errors::unavailable)?
        .to_owned();
    let ext = src
        .get("ext")
        .and_then(Value::as_str)
        .ok_or_else(errors::unavailable)?
        .to_owned();
    let in_ms = src.get("inMs").and_then(Value::as_u64).unwrap_or(0);
    let duration_ms = src
        .get("durationMs")
        .and_then(Value::as_u64)
        .unwrap_or(1_000)
        .max(1);
    let speed = src
        .get("speed")
        .and_then(Value::as_f64)
        .filter(|s| s.is_finite() && *s >= 0.25 && *s <= 4.0)
        .unwrap_or(1.0);
    let language = src
        .get("language")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or(fallback_lang);
    Ok(TranscribePlan {
        hash,
        ext,
        in_ms,
        duration_ms,
        speed,
        model,
        language,
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn spawn_job_for_kind(
    job_kind: JobKind,
    job: Arc<GenerationJob>,
    reply: &Value,
    parsed: Parsed,
    resolved: Resolved,
    count: u8,
    held: Vec<(String, String)>,
    req_len: Option<u64>,
) -> Result<(), ServiceError> {
    let scope = crate::studio::mcp::work::current();
    match job_kind {
        JobKind::Transcribe => {
            let plan = match plan_from_begin_reply(reply, resolved.model, parsed.wire.language) {
                Ok(plan) => plan,
                Err(error) => {
                    let fut = runner::settle_unknown(job, error.clone());
                    tauri::async_runtime::spawn(crate::studio::mcp::work::scope(scope, fut));
                    return Err(error);
                }
            };
            tauri::async_runtime::spawn(crate::studio::mcp::work::scope(scope, run(job, plan)));
        }
        JobKind::Audio => {
            let plan = AudioPlan {
                kind: parsed.wire.media_kind().to_owned(),
                prompt: (!parsed.wire.prompt.is_empty()).then_some(parsed.wire.prompt),
                text: parsed.wire.text,
                model: resolved.model,
                params: resolved.params,
                requested_length_s: req_len,
                refs: held,
            };
            tauri::async_runtime::spawn(crate::studio::mcp::work::scope(
                scope,
                runner_audio::run(job, plan),
            ));
        }
        JobKind::Image => {
            let plan = Plan {
                count: usize::from(count),
                prompt: parsed.wire.prompt,
                model: resolved.model,
                params: resolved.params,
                refs: held,
            };
            tauri::async_runtime::spawn(crate::studio::mcp::work::scope(
                scope,
                runner::run(job, plan),
            ));
        }
    }
    Ok(())
}

pub(crate) async fn run(job: Arc<GenerationJob>, plan: TranscribePlan) {
    let effects = LiveTranscribeEffects { job: job.clone() };
    if let Err(error) = drive_transcribe(&job.fences, &effects, &job.id, job.deadline, &plan).await
    {
        let args = json!({
            "generationId": job.id,
            "code": error.code,
            "message": error.message,
        });
        let _ = effects
            .fail(args, Deadline(Instant::now() + FAILURE_GRACE))
            .await;
    }
    job.state.generations.notify_changed();
}

pub(super) async fn drive_transcribe(
    fences: &Fences,
    effects: &dyn TranscribeEffects,
    id: &str,
    deadline: Deadline,
    plan: &TranscribePlan,
) -> Result<Value, ServiceError> {
    effects
        .host(
            "generation.progress",
            json!({"generationId": id, "done": 0}),
            deadline,
        )
        .await?;
    fences.check_at(deadline).await?;

    let temp_dir = TempTranscribeDir::create(&effects.app_data_dir())?;
    let parts = effects
        .extract_audio_parts(
            plan.hash.clone(),
            plan.ext.clone(),
            plan.in_ms,
            plan.duration_ms,
            temp_dir.path().to_path_buf(),
        )
        .await?;
    if parts.is_empty() {
        return Err(ServiceError::new(
            "unsupported_format",
            "This media item does not have a readable audio track.",
            false,
        ));
    }

    // Validate all extracted part files are <= 25 MiB BEFORE any paid gateway call (R13).
    for part in &parts {
        if part.offset_ms >= plan.duration_ms {
            continue;
        }
        let len = std::fs::metadata(&part.file)
            .map(|m| m.len())
            .map_err(|_| errors::unavailable())?;
        if len == 0 || len > TRANSCRIBE_MAX_PART_BYTES {
            return Err(ServiceError::new(
                "audio_too_large",
                "Extracted audio part exceeds the 25 MB limit.",
                false,
            ));
        }
    }

    let speed = if plan.speed.is_finite() && plan.speed > 0.0 {
        plan.speed
    } else {
        1.0
    };
    let mut detected_language = plan.language.clone().unwrap_or_default();
    let mut merged_words: Vec<Value> = Vec::new();

    for (idx, part) in parts.iter().enumerate() {
        if part.offset_ms >= plan.duration_ms || merged_words.len() >= MAX_CAPTION_WORDS {
            break;
        }
        fences.check_at(deadline).await?;
        let profile = MediaProfile::audio_within(deadline.remaining(AUDIO_JOB_DEADLINE)?)?;
        let idem_key = if idx == 0 {
            id.to_owned()
        } else {
            format!("{id}-p{idx}")
        };
        fences.retain_paid();
        let reply = effects
            .transcribe_part(
                part.file.clone(),
                plan.model.clone(),
                plan.language.clone(),
                idem_key,
                profile,
            )
            .await?;

        if detected_language.is_empty() && !reply.language.trim().is_empty() {
            detected_language = reply.language.trim().to_owned();
        }
        for word in reply.words {
            if merged_words.len() >= MAX_CAPTION_WORDS {
                break;
            }
            let text = word.text.trim();
            if text.is_empty() {
                continue;
            }
            let local_start = u64::try_from(word.start_ms.max(0)).unwrap_or(0);
            let local_end = u64::try_from(word.end_ms.max(word.start_ms.max(0) + 1)).unwrap_or(1);
            let raw_start = part.offset_ms.saturating_add(local_start);
            if raw_start >= plan.duration_ms {
                continue;
            }
            let raw_end = part
                .offset_ms
                .saturating_add(local_end)
                .min(plan.duration_ms)
                .max(raw_start + 1);
            let timeline_ms = ((raw_start as f64) / speed).round().max(0.0) as u64;
            let timeline_dur = (((raw_end - raw_start) as f64) / speed).round().max(1.0) as u64;
            merged_words.push(json!({
                "ms": timeline_ms,
                "dur": timeline_dur,
                "text": text,
            }));
        }
    }

    drop(temp_dir);

    fences.check_at(deadline).await?;
    effects
        .host(
            "generation.progress",
            json!({"generationId": id, "done": 1}),
            deadline,
        )
        .await?;

    let mut tx_payload = json!({
        "durationMs": plan.duration_ms,
        "words": merged_words,
    });
    if !detected_language.is_empty() {
        tx_payload["language"] = json!(detected_language);
    }
    effects
        .host(
            "generation.complete",
            json!({
                "generationId": id,
                "transcribe": tx_payload,
            }),
            deadline,
        )
        .await
}
