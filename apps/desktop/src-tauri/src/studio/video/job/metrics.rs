//! How exports end, for the export success rate and its duration.

use std::time::Instant;

use exec_domain::reliability::ServiceError;

use super::registry::JobSnapshot;
use super::state::{JobErrorCode, JobState};

/// The catalog's outcome for a finished job, or `None` while it is still running.
fn outcome(state: JobState) -> Option<&'static str> {
    Some(match state {
        JobState::Done => "done",
        JobState::Cancelled => "cancelled",
        JobState::Failed(code) => match code {
            JobErrorCode::Cancelled => "cancelled",
            JobErrorCode::DiskFull => "disk_full",
            JobErrorCode::NotEnoughMemory => "out_of_memory",
            JobErrorCode::Timeout => "timeout",
            JobErrorCode::UnsupportedFormat
            | JobErrorCode::NoVideoTrack
            | JobErrorCode::CorruptMedia => "bad_media",
            JobErrorCode::Busy
            | JobErrorCode::AgentBusy
            | JobErrorCode::InvalidRequest
            | JobErrorCode::PathDenied => "refused",
            JobErrorCode::WebkitFailed | JobErrorCode::ExportFailed | JobErrorCode::Internal => {
                "failed"
            }
        },
        JobState::Idle
        | JobState::Preparing
        | JobState::Capturing
        | JobState::Encoding
        | JobState::Verifying
        | JobState::Saving
        | JobState::Cancelling => return None,
    })
}

/// Counts an export request that ended before a job could start.
pub(in crate::studio::video) fn record_start_failure(code: JobErrorCode) {
    if let Some(outcome) = outcome(JobState::Failed(code)) {
        exec_runtime_metrics::inc(
            exec_runtime_metrics::VIDEO_EXPORTS_TOTAL,
            &[("outcome", outcome)],
        );
    }
}

/// Maps a pre-job `ServiceError` on `studio_export_start` to `JobErrorCode` and counts it.
pub(in crate::studio::video) fn record_start_service_error(error: &ServiceError) {
    let code = match error.code.as_str() {
        "busy" => JobErrorCode::Busy,
        "agent_busy" => JobErrorCode::AgentBusy,
        "not_allowed" | "forbidden" => JobErrorCode::PathDenied,
        "invalid_arguments" | "invalid_request" | "not_found" => JobErrorCode::InvalidRequest,
        _ => JobErrorCode::ExportFailed,
    };
    record_start_failure(code);
}

/// Counts one finished export, and times it when it succeeded. Called once per job.
pub(super) fn record_finished(snapshot: &JobSnapshot, started: Instant) {
    let Some(outcome) = outcome(snapshot.state) else {
        return;
    };
    exec_runtime_metrics::inc(
        exec_runtime_metrics::VIDEO_EXPORTS_TOTAL,
        &[("outcome", outcome)],
    );
    if snapshot.state == JobState::Done {
        exec_runtime_metrics::observe(
            exec_runtime_metrics::VIDEO_EXPORT_DURATION_SECONDS,
            started.elapsed().as_secs_f64(),
            &[],
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_end_state_maps_to_a_catalog_outcome_and_running_states_to_none() {
        assert_eq!(outcome(JobState::Done), Some("done"));
        assert_eq!(outcome(JobState::Cancelled), Some("cancelled"));
        assert_eq!(
            outcome(JobState::Failed(JobErrorCode::Cancelled)),
            Some("cancelled")
        );
        assert_eq!(
            outcome(JobState::Failed(JobErrorCode::DiskFull)),
            Some("disk_full")
        );
        assert_eq!(
            outcome(JobState::Failed(JobErrorCode::NotEnoughMemory)),
            Some("out_of_memory")
        );
        assert_eq!(
            outcome(JobState::Failed(JobErrorCode::Timeout)),
            Some("timeout")
        );
        assert_eq!(
            outcome(JobState::Failed(JobErrorCode::CorruptMedia)),
            Some("bad_media")
        );
        assert_eq!(
            outcome(JobState::Failed(JobErrorCode::Busy)),
            Some("refused")
        );
        assert_eq!(
            outcome(JobState::Failed(JobErrorCode::AgentBusy)),
            Some("refused")
        );
        assert_eq!(
            outcome(JobState::Failed(JobErrorCode::PathDenied)),
            Some("refused")
        );
        assert_eq!(
            outcome(JobState::Failed(JobErrorCode::WebkitFailed)),
            Some("failed")
        );
        for running in [
            JobState::Idle,
            JobState::Preparing,
            JobState::Capturing,
            JobState::Encoding,
            JobState::Verifying,
            JobState::Saving,
            JobState::Cancelling,
        ] {
            assert_eq!(outcome(running), None);
        }
    }

    #[test]
    fn a_finished_export_is_counted_and_only_a_successful_one_is_timed() {
        let _turn = crate::metrics::global_test_lock();
        exec_runtime_metrics::set_enabled(true);
        let _ = exec_runtime_metrics::drain();
        let snapshot = |state| JobSnapshot {
            job_id: "job".into(),
            state,
            pct: 0,
            started_at_ms: 0,
            error: None,
            output: None,
        };
        record_finished(&snapshot(JobState::Done), Instant::now());
        record_finished(
            &snapshot(JobState::Failed(JobErrorCode::Timeout)),
            Instant::now(),
        );
        record_finished(&snapshot(JobState::Encoding), Instant::now());
        let batch = exec_runtime_metrics::drain().expect("recorded");
        exec_runtime_metrics::set_enabled(false);
        let names: Vec<_> = batch
            .samples
            .iter()
            .map(|s| (s.name.as_str(), s.labels.get("outcome").map(String::as_str)))
            .collect();
        assert_eq!(
            names
                .iter()
                .filter(|(n, _)| *n == "exec_video_exports_total")
                .count(),
            2
        );
        assert!(names.contains(&("exec_video_exports_total", Some("done"))));
        assert!(names.contains(&("exec_video_exports_total", Some("timeout"))));
        assert_eq!(
            names
                .iter()
                .filter(|(n, _)| *n == "exec_video_export_duration_seconds")
                .count(),
            1
        );
    }

    #[test]
    fn early_start_failures_record_refused_and_failed_outcomes_without_duration() {
        let _turn = crate::metrics::global_test_lock();
        exec_runtime_metrics::set_enabled(true);
        let _ = exec_runtime_metrics::drain();

        record_start_failure(JobErrorCode::Busy);
        record_start_failure(JobErrorCode::AgentBusy);
        record_start_service_error(&ServiceError::new("not_allowed", "folder", false));
        record_start_service_error(&ServiceError::new("unavailable", "plan", true));
        record_start_failure(JobErrorCode::Internal);

        let batch = exec_runtime_metrics::drain().expect("recorded");
        exec_runtime_metrics::set_enabled(false);
        let count_for = |wanted: &str| {
            batch
                .samples
                .iter()
                .find(|s| {
                    s.name == exec_runtime_metrics::VIDEO_EXPORTS_TOTAL
                        && s.labels.get("outcome").map(String::as_str) == Some(wanted)
                })
                .map(|s| s.value)
        };
        assert_eq!(count_for("refused"), Some(3.0));
        assert_eq!(count_for("failed"), Some(2.0));
        assert!(batch
            .samples
            .iter()
            .all(|s| s.name != exec_runtime_metrics::VIDEO_EXPORT_DURATION_SECONDS));
    }
}
