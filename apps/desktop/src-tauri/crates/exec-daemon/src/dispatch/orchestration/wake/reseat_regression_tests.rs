use super::pump_wakes;
use super::test_support::{services_with_active_run, set_attempt_running, wake_row};

#[test]
fn a_lost_parent_starts_recovery_without_waiting_for_an_anchor() {
    let services = services_with_active_run();
    set_attempt_running(&services);
    services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET state='closed' WHERE id='parent-1'",
            [],
        )
        .unwrap();

    pump_wakes(&services);

    let (_, _, spent, skip) = wake_row(&services).expect("recovery attempt");
    assert_eq!(spent, 1, "recovery must consume the bounded wake allowance");
    assert_eq!(skip.as_deref(), Some("reseat_record_unavailable"));
}

#[test]
fn a_pre_v62_chat_run_without_a_record_is_rematerialized_before_reseat() {
    let services = services_with_active_run();
    set_attempt_running(&services);
    let worktree = tempfile::tempdir().expect("worktree");
    services
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "UPDATE threads SET worktree_path='{}' WHERE id='thread-1';
             UPDATE conversations SET state='closed' WHERE id='parent-1';",
            worktree.path().display()
        ))
        .unwrap();

    pump_wakes(&services);

    let (_, _, _, skip) = wake_row(&services).expect("recovery attempt");
    assert_ne!(
        skip.as_deref(),
        Some("reseat_record_unavailable"),
        "the record is rebuilt from the Run's stored brief"
    );
    let record = worktree.path().join(".exec/runs/run-1/record");
    assert!(record.join("brief.md").is_file());
    assert!(record.join("state.json").is_file());
}
