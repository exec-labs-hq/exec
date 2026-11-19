pub mod support;

mod daemon_tests;
mod exec_db_baseline;
mod regression_agent_intake;
mod regression_agent_session_import;
mod regression_audit_checkout;
mod regression_cancellation_and_concurrency;
mod regression_candidate_approval_atomicity;
mod regression_candidate_approval_isolation;
mod regression_candidate_evidence;
mod regression_candidate_origin;
mod regression_candidate_pagination;
mod regression_candidate_relation;
mod regression_chat_processing_derive;
mod regression_console_search;
mod regression_content_level;
mod regression_curation_atomicity;
mod regression_curation_bounds;
mod regression_curation_candidate_identity;
mod regression_curation_controls;
mod regression_curation_gate_wait;
mod regression_curation_history_retention;
mod regression_curation_holds;
mod regression_curation_limits;
mod regression_curation_migration;
mod regression_curation_project_default;
mod regression_curation_queue;
mod regression_curation_starvation;
mod regression_curation_sweeper;
mod regression_curation_triage;
mod regression_curation_writer;
mod regression_curation_writer_context;
mod regression_curation_writer_scope;
mod regression_db_containment;
mod regression_db_identity;
mod regression_defects;
mod regression_droid_removal;
mod regression_external_search_index;
mod regression_external_search_lifecycle;
mod regression_external_search_size;
mod regression_fingerprint;
mod regression_ingest_connection_bounds;
mod regression_ingest_contract;
mod regression_ingest_deadline;
mod regression_ingest_hook_ack;
mod regression_intake_classifier;
mod regression_intake_receipts;
mod regression_intake_suspects;
mod regression_legacy_cleanup_startup;
mod regression_memory_list;
mod regression_memory_settings;
mod regression_metadata_redaction;
mod regression_migration_checksums;
mod regression_note_capacity;
mod regression_note_cursor;
mod regression_note_fts_isolation;
mod regression_note_fts_sync;
mod regression_note_identity;
mod regression_note_operations;
mod regression_note_overview;
mod regression_note_pagination;
mod regression_note_performance;
mod regression_note_response_budget;
mod regression_note_retrieve;
mod regression_note_search_baseline;
mod regression_operation_recovery;
mod regression_owner_lifetime;
mod regression_person_feedback;
mod regression_personal_chat_intake;
mod regression_processing_status;
mod regression_project_alias_registration;
mod regression_project_changes;
mod regression_project_scope;
mod regression_project_scope_guard;
mod regression_query_connection_bounds;
mod regression_queue;
mod regression_queue_idle;
mod regression_receipt_retention;
mod regression_recovery_checkout_isolation;
mod regression_recovery_index;
mod regression_recovery_index_migration;
mod regression_recovery_resolution;
mod regression_recovery_resolution_atomicity;
mod regression_retired_source_sync;
mod regression_review_trajectory;
mod regression_scheduler;
mod regression_search_scope;
mod regression_search_v2;
mod regression_socket_ownership;
mod regression_source_capabilities;
mod regression_source_failure;
mod regression_spool_replay;
mod regression_status_preconditions;
mod regression_streaming_import;
mod regression_trajectory;
mod regression_trajectory_event_paging;
mod regression_trajectory_payloads;
mod regression_trajectory_search;
mod regression_trajectory_summary;
mod regression_writer_route_upgrade;

#[test]
fn every_integration_test_file_is_wired_into_mod_rs() {
    use std::collections::BTreeSet;
    use std::path::Path;

    let tests_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let on_disk: BTreeSet<String> = std::fs::read_dir(&tests_dir)
        .expect("read exec-memoryd tests directory")
        .map(|entry| entry.expect("read tests dir entry").path())
        .filter(|path| {
            path.is_file() && path.extension().and_then(|ext| ext.to_str()) == Some("rs")
        })
        .filter_map(|path| {
            path.file_stem()
                .and_then(|stem| stem.to_str())
                .map(str::to_owned)
        })
        .filter(|stem| stem != "mod")
        .collect();

    let declared: BTreeSet<String> = include_str!("mod.rs")
        .lines()
        .map(str::trim)
        .filter_map(|line| line.strip_prefix("mod ")?.strip_suffix(';'))
        .map(str::to_owned)
        .collect();

    assert_eq!(
        declared, on_disk,
        "every crates/exec-memoryd/tests/*.rs file must have a matching `mod <name>;` in tests/mod.rs"
    );
}
