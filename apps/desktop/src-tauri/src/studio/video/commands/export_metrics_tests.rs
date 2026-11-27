use serde_json::json;

use super::export_types::{ensure_export_folder_granted, parse_host_start_plan};
use crate::studio::video::job::{
    metrics as job_metrics, run_types::RevealMetaInput, state::JobErrorCode,
};

const PID: &str = "cp_11111111-1111-1111-1111-111111111111";

#[test]
fn pre_start_export_refusals_and_plan_failures_record_video_export_outcomes() {
    let _turn = crate::metrics::global_test_lock();
    exec_runtime_metrics::set_enabled(true);
    let _ = exec_runtime_metrics::drain();

    let ungranted = ensure_export_folder_granted(Some("/tmp/not-granted-export-folder"))
        .inspect_err(job_metrics::record_start_service_error);
    assert!(ungranted.is_err());

    let bad_plan = parse_host_start_plan(
        json!({ "invalid": true }),
        "exp_1".into(),
        PID.into(),
        None,
        None,
        RevealMetaInput {
            thread_id: "th_1".into(),
            local_epoch: 1,
            account_epoch: 1,
        },
    )
    .inspect_err(job_metrics::record_start_service_error);
    assert!(bad_plan.is_err());

    job_metrics::record_start_failure(JobErrorCode::Busy);
    job_metrics::record_start_failure(JobErrorCode::AgentBusy);
    job_metrics::record_start_failure(JobErrorCode::Internal);

    let batch = exec_runtime_metrics::drain().expect("video export outcomes recorded");
    exec_runtime_metrics::set_enabled(false);
    let count = |outcome: &str| {
        batch
            .samples
            .iter()
            .find(|s| {
                s.name == exec_runtime_metrics::VIDEO_EXPORTS_TOTAL
                    && s.labels.get("outcome").map(String::as_str) == Some(outcome)
            })
            .map(|s| s.value)
    };
    assert_eq!(count("refused"), Some(3.0));
    assert_eq!(count("failed"), Some(2.0));
}
