use super::delivery::{FALLBACK_TRUNCATION_MARKER, REPORT_MAX_SCALARS};
use super::delivery_test_support::{fixture, report, NOW};
use super::*;

#[test]
fn reports_replay_by_request_and_keep_the_last_final_result() {
    let (store, admission) = fixture();
    let progress = store
        .record_worker_report(
            report(
                &admission,
                "progress-1",
                "Checking callers.",
                ReportKind::Progress,
            ),
            NOW,
        )
        .unwrap();
    let replay = store
        .record_worker_report(
            report(
                &admission,
                "progress-1",
                "Checking callers.",
                ReportKind::Progress,
            ),
            NOW + 1,
        )
        .unwrap();
    assert_eq!(replay.disposition, ReportDisposition::Replayed);
    assert_eq!(replay.report_id, progress.report_id);

    let final_report = store
        .record_worker_report(
            report(
                &admission,
                "final-1",
                "All callers are safe.",
                ReportKind::Final,
            ),
            NOW + 2,
        )
        .unwrap();
    assert_eq!(final_report.disposition, ReportDisposition::Superseded);
    assert!(store
        .record_worker_report(
            report(
                &admission,
                "late-progress",
                "Old progress.",
                ReportKind::Progress
            ),
            NOW + 3,
        )
        .is_err());

    store
        .settle_worker_attempt(
            &admission.worker_id,
            admission.generation,
            "succeeded",
            None,
            NOW + 4,
        )
        .unwrap();
    let delivery = store
        .worker_delivery_status(&admission.worker_id, admission.generation)
        .unwrap();
    assert_eq!(delivery.result_source, ResultSource::Explicit);
    assert_eq!(
        delivery.current_report_id.as_deref(),
        Some(final_report.report_id.as_str())
    );
    assert_eq!(
        delivery.current_report_summary.as_deref(),
        Some("All callers are safe.")
    );
}

#[test]
fn durable_report_outlives_the_bounded_mailbox_notice() {
    let (store, admission) = fixture();
    let summary = "x".repeat(REPORT_MAX_SCALARS);
    store
        .record_worker_report(
            report(&admission, "final-1", &summary, ReportKind::Final),
            NOW,
        )
        .unwrap();

    let mailbox = store
        .mailbox_list(&admission.worker_id, Some(admission.generation), true)
        .unwrap();
    assert_eq!(
        mailbox[0].payload_text.chars().count(),
        MAX_MAILBOX_PAYLOAD_CHARS
    );
    let delivery = store
        .worker_delivery_status(&admission.worker_id, admission.generation)
        .unwrap();
    assert_eq!(
        delivery.current_report_summary.as_deref(),
        Some(summary.as_str())
    );
}

#[test]
fn fallback_truncation_keeps_its_marker_inside_the_durable_limit() {
    let captured = super::fallback::truncate_fallback(&"x".repeat(REPORT_MAX_SCALARS + 1));

    assert_eq!(captured.chars().count(), REPORT_MAX_SCALARS);
    assert!(captured.ends_with(FALLBACK_TRUNCATION_MARKER));
}

#[test]
fn absent_delivery_has_no_result() {
    let (store, admission) = fixture();
    let delivery = store
        .worker_delivery_status(&admission.worker_id, admission.generation)
        .unwrap();

    assert_eq!(delivery.result_source, ResultSource::None);
}

#[test]
fn settling_after_a_progress_report_keeps_the_current_report_visible() {
    let (store, admission) = fixture();
    let progress = store
        .record_worker_report(
            report(
                &admission,
                "progress-1",
                "The inspection is half complete.",
                ReportKind::Progress,
            ),
            NOW,
        )
        .unwrap();

    store
        .settle_worker_attempt(
            &admission.worker_id,
            admission.generation,
            "succeeded",
            None,
            NOW + 1,
        )
        .unwrap();

    let delivery = store
        .worker_delivery_status(&admission.worker_id, admission.generation)
        .unwrap();
    assert_eq!(delivery.result_source, ResultSource::Explicit);
    assert_eq!(
        delivery.current_report_id.as_deref(),
        Some(progress.report_id.as_str())
    );
    assert_eq!(
        delivery.current_report_summary.as_deref(),
        Some("The inspection is half complete.")
    );
}
