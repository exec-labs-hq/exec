//! Supervised export job driver (`Preparing -> Capturing -> Encoding -> Verifying -> Saving -> Done`).
use std::{sync::Arc, time::Instant};

use exec_domain::reliability::ServiceError;
use serde_json::Value;

use super::precheck::{prepare_export_inputs, PreparedExportInputs};
use super::registry::{
    ExportJobError, ExportOutputInfo, HeavyJobGuard, JobRegistry, JobSnapshot, RegistryError,
    RevealTarget,
};
use super::run_steps::{map_helper_err, run_export_step, run_motion_captures, StepAbort};
use super::run_types::{
    CatchUnwindFuture, ExportJobRequest, ExportRunDeps, ThrottledExportEmitter,
};
use super::save::{
    compute_export_base_stem, format_local_timestamp_now, publish_export_output_atomic,
};
use super::state::{
    now_ms, write_state_file, JobErrorCode, JobState, PersistedJobState, BUSY_EXPORT_MESSAGE,
};
use crate::studio::video::derive::LazyDeriveWorker;
use crate::studio::video::helper_fs::JobDirGuard;

struct DerivePauseGuard(Option<Arc<LazyDeriveWorker>>);
impl DerivePauseGuard {
    fn acquire(derive: Option<Arc<LazyDeriveWorker>>) -> Self {
        if let Some(ref w) = derive {
            w.pause();
        }
        Self(derive)
    }
}
impl Drop for DerivePauseGuard {
    fn drop(&mut self) {
        if let Some(ref w) = self.0 {
            w.resume();
        }
    }
}

pub fn acquire_export_slot(
    registry: &Arc<JobRegistry>,
    job_id: &str,
) -> Result<HeavyJobGuard, ServiceError> {
    acquire_export_slot_for_epoch(registry, job_id, None)
}

pub fn acquire_export_slot_for_epoch(
    registry: &Arc<JobRegistry>,
    job_id: &str,
    local_epoch: Option<u64>,
) -> Result<HeavyJobGuard, ServiceError> {
    match registry.start_heavy_for_epoch(job_id, local_epoch) {
        Ok(guard) => Ok(guard),
        Err(RegistryError::Busy) => Err(ServiceError::new("busy", BUSY_EXPORT_MESSAGE, true)),
        Err(other) => Err(other.to_service_error()),
    }
}

pub async fn run_export_job(
    guard: HeavyJobGuard,
    req: ExportJobRequest,
    deps: ExportRunDeps,
) -> JobSnapshot {
    let started = Instant::now();
    let job_id = req.job_id.clone();
    let emitter = Arc::new(ThrottledExportEmitter::new(
        job_id.clone(),
        deps.on_event.clone(),
    ));
    let fut = run_export_inner(Arc::new(guard), req, deps, emitter.clone());

    let snapshot = match CatchUnwindFuture(Box::pin(fut)).await {
        Ok(snap) => snap,
        Err(_) => {
            let err = ExportJobError {
                code: JobErrorCode::Internal,
                message: JobErrorCode::Internal.user_message().to_owned(),
                stderr_tail: None,
            };
            let snap = JobSnapshot {
                job_id,
                state: JobState::Failed(JobErrorCode::Internal),
                pct: 0,
                started_at_ms: now_ms(),
                error: Some(err),
                output: None,
            };
            emitter.emit_snapshot(snap.to_event_payload());
            snap
        }
    };
    super::metrics::record_finished(&snapshot, started);
    snapshot
}

fn finish_abort(
    guard: &HeavyJobGuard,
    emitter: &ThrottledExportEmitter,
    abort: StepAbort,
) -> JobSnapshot {
    match abort {
        StepAbort::Cancelled => emitter.finish_cancelled(guard),
        StepAbort::Failed(code, msg, tail) => emitter.finish_failed(guard, code, msg, tail),
    }
}

async fn run_export_inner(
    guard: Arc<HeavyJobGuard>,
    req: ExportJobRequest,
    deps: ExportRunDeps,
    emitter: Arc<ThrottledExportEmitter>,
) -> JobSnapshot {
    let _pause = DerivePauseGuard::acquire(deps.derive.clone());
    let cancel = guard.cancel_token();
    if cancel.is_cancelled() {
        return emitter.finish_cancelled(&guard);
    }

    let _ = guard.transition(JobState::Preparing);
    emitter.emit_state(&guard, JobState::Preparing);
    deps.probe.before_phase(JobState::Preparing);
    if cancel.is_cancelled() {
        return emitter.finish_cancelled(&guard);
    }

    let Ok(job_dir) = JobDirGuard::create(&deps.config.app_data_dir, &req.job_id) else {
        return emitter.finish_internal(&guard);
    };
    let _ = write_state_file(
        job_dir.path(),
        &PersistedJobState::new(req.job_id.clone(), JobState::Preparing, None),
    );

    let (probe, resolver, job_dir_path) = (
        deps.probe.clone(),
        deps.resolve_source.clone(),
        job_dir.path().to_path_buf(),
    );
    let (req_folder, def_dl, est_bytes) = (
        req.requested_folder.clone(),
        req.default_downloads_dir.clone(),
        req.est_bytes,
    );
    let (spec_c, clips_c, media_c) = (req.spec.clone(), req.clips.clone(), req.media.clone());
    let prepared: PreparedExportInputs = match tokio::task::spawn_blocking(move || {
        prepare_export_inputs(
            probe.as_ref(),
            &resolver,
            &job_dir_path,
            req_folder.as_deref(),
            def_dl.as_deref(),
            est_bytes,
            &spec_c,
            &clips_c,
            &media_c,
        )
    })
    .await
    {
        Ok(Ok(p)) => p,
        Ok(Err((code, msg))) => return emitter.finish_failed(&guard, code, msg, None),
        Err(_) => return emitter.finish_internal(&guard),
    };
    if cancel.is_cancelled() {
        return emitter.finish_cancelled(&guard);
    }

    let has_motion = !req.motion_spans.is_empty();
    if has_motion {
        if let Err(abort) = run_motion_captures(
            &req,
            &deps,
            &job_dir,
            &prepared.canon_job_dir,
            &prepared.resolved_sources,
            &guard,
            &emitter,
        )
        .await
        {
            return finish_abort(&guard, &emitter, abort);
        }
    }

    let base_pct: u8 = if has_motion { 40 } else { 0 };
    let _ = guard.transition(JobState::Encoding);
    guard.set_progress(base_pct);
    emitter.emit_state(&guard, JobState::Encoding);
    deps.probe.before_phase(JobState::Encoding);
    if cancel.is_cancelled() {
        return emitter.finish_cancelled(&guard);
    }

    let exp_ok = match run_export_step(
        &deps,
        &req.job_id,
        &job_dir,
        prepared.rewritten_spec,
        &guard,
        &emitter,
        base_pct,
    )
    .await
    {
        Ok(ok) => ok,
        Err(err) => return finish_abort(&guard, &emitter, map_helper_err(err, &req.clips, false)),
    };
    if cancel.is_cancelled() {
        return emitter.finish_cancelled(&guard);
    }
    if guard.state() == JobState::Encoding {
        let _ = guard.transition(JobState::Verifying);
        guard.set_progress(99);
        emitter.emit_state(&guard, JobState::Verifying);
        deps.probe.before_phase(JobState::Verifying);
        if cancel.is_cancelled() {
            return emitter.finish_cancelled(&guard);
        }
    }

    let _ = guard.transition(JobState::Saving);
    guard.set_progress(99);
    let _ = write_state_file(
        job_dir.path(),
        &PersistedJobState::new(req.job_id.clone(), JobState::Saving, None),
    );
    emitter.emit_state(&guard, JobState::Saving);
    deps.probe.before_phase(JobState::Saving);
    if cancel.is_cancelled() {
        return emitter.finish_cancelled(&guard);
    }

    let ts = req
        .timestamp_override
        .clone()
        .unwrap_or_else(format_local_timestamp_now);
    let base_stem = compute_export_base_stem(&req.project_title, req.custom_name.as_deref(), &ts);
    let part_mp4 = prepared.canon_job_dir.join("output.part.mp4");
    let out_dir = prepared.out_dir;
    let cancel_save = cancel.clone();
    let (final_path, final_name) = match tokio::task::spawn_blocking(move || {
        publish_export_output_atomic(&part_mp4, &out_dir, &base_stem, &cancel_save)
    })
    .await
    {
        Ok(Ok(pair)) => pair,
        Ok(Err((JobErrorCode::Cancelled, _))) => return emitter.finish_cancelled(&guard),
        Ok(Err((code, msg))) => return emitter.finish_failed(&guard, code, msg, None),
        Err(_) => return emitter.finish_internal(&guard),
    };

    let Ok(handle) = (deps.on_complete)(final_path.clone()).await else {
        let _ = std::fs::remove_file(&final_path);
        return emitter.finish_internal(&guard);
    };

    let bytes = exp_ok
        .result
        .get("bytes")
        .and_then(Value::as_u64)
        .or_else(|| std::fs::metadata(&final_path).ok().map(|m| m.len()))
        .unwrap_or(0);
    let duration_ms = exp_ok
        .result
        .get("durationMs")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let loudness = exp_ok
        .result
        .get("loudness")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite());
    drop(job_dir);

    let output = ExportOutputInfo {
        handle,
        project_id: req.project_id.clone(),
        file_name: final_name,
        bytes,
        duration_ms,
        plan_hash: req.plan_hash,
        loudness,
    };
    let reveal = req.reveal_meta.map(|meta| RevealTarget {
        project_id: req.project_id,
        thread_id: meta.thread_id,
        local_epoch: meta.local_epoch,
        account_epoch: meta.account_epoch,
        output_path: final_path,
    });
    let snap = guard
        .finish_detailed(JobState::Done, None, Some(output), reveal)
        .expect("transition Saving -> Done");
    emitter.emit_snapshot(snap.to_event_payload());
    snap
}
