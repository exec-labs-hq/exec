//! Plan-mode provisioning: one folder per chat, recorded in `plan_sessions`,
//! and no Loop or Run anywhere.

use std::path::Path;

use super::board_tests::fixture;

const REQUEST: &str = "Make the websocket port follow the dev server port.";

fn folder_of(directory: &str) -> String {
    Path::new(directory)
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .to_string()
}

fn count(f: &super::board_tests::Fixture, sql: &str) -> i64 {
    f.store
        .lock_connection()
        .unwrap()
        .query_row(sql, [], |row| row.get(0))
        .unwrap()
}

#[test]
fn provisioning_records_a_session_and_creates_no_loop_or_run() {
    let f = fixture();
    let artifacts = f
        .store
        .provision_plan_for_chat("user-1", "thread-1", "conversation-1", REQUEST)
        .unwrap();

    let folder = folder_of(&artifacts.directory);
    assert!(folder.starts_with("EXE-1-"), "{folder}");
    assert!(Path::new(&artifacts.directory).join("plan.md").is_file());
    assert!(Path::new(&artifacts.directory).join("request.md").is_file());
    assert_eq!(
        count(
            &f,
            "SELECT COUNT(*) FROM plan_sessions WHERE plan_folder IS NOT NULL"
        ),
        1
    );
    assert_eq!(count(&f, "SELECT COUNT(*) FROM loops"), 0);
    assert_eq!(count(&f, "SELECT COUNT(*) FROM runs"), 0);
}

#[test]
fn provisioning_again_for_the_same_chat_reuses_its_folder() {
    let f = fixture();
    let first = f
        .store
        .provision_plan_for_chat("user-1", "thread-1", "conversation-1", REQUEST)
        .unwrap();
    let again = f
        .store
        .provision_plan_for_chat(
            "user-1",
            "thread-1",
            "conversation-1",
            "A different request.",
        )
        .unwrap();

    assert_eq!(first, again);
    assert_eq!(count(&f, "SELECT COUNT(*) FROM plan_sessions"), 1);
}

#[test]
fn a_second_chat_gets_the_next_number_even_with_the_same_request() {
    let f = fixture();
    let first = f
        .store
        .provision_plan_for_chat("user-1", "thread-1", "conversation-1", REQUEST)
        .unwrap();
    let second = f
        .store
        .provision_plan_for_chat("user-1", "thread-1", "conversation-2", REQUEST)
        .unwrap();

    assert!(folder_of(&first.directory).starts_with("EXE-1-"));
    assert!(folder_of(&second.directory).starts_with("EXE-2-"));
}

#[test]
fn a_resumed_chat_finds_its_folder_and_an_ordinary_chat_finds_none() {
    let f = fixture();
    let artifacts = f
        .store
        .provision_plan_for_chat("user-1", "thread-1", "conversation-1", REQUEST)
        .unwrap();

    assert_eq!(
        f.store
            .plan_session_artifacts("user-1", "conversation-1")
            .unwrap(),
        Some(artifacts)
    );
    assert_eq!(
        f.store
            .plan_session_artifacts("user-1", "ordinary-chat")
            .unwrap(),
        None
    );
}

#[test]
fn another_user_neither_provisions_into_nor_reads_the_chat() {
    let f = fixture();
    assert!(f
        .store
        .provision_plan_for_chat("user-2", "thread-1", "conversation-9", REQUEST)
        .is_err());
    f.store
        .provision_plan_for_chat("user-1", "thread-1", "conversation-1", REQUEST)
        .unwrap();
    assert_eq!(
        f.store
            .plan_session_artifacts("user-2", "conversation-1")
            .unwrap(),
        None
    );
    assert_eq!(count(&f, "SELECT COUNT(*) FROM plan_sessions"), 1);
}

#[test]
fn an_unavailable_thread_provisions_nothing() {
    let f = fixture();
    assert!(f
        .store
        .provision_plan_for_chat("user-1", "no-such-thread", "conversation-1", REQUEST)
        .is_err());
    assert!(f
        .store
        .provision_plan_for_chat("user-1", "thread-1", "conversation-1", "  \n")
        .is_err());
    assert_eq!(count(&f, "SELECT COUNT(*) FROM plan_sessions"), 0);
    assert!(
        !f.worktree.path().join(".exec/plans").exists() || {
            std::fs::read_dir(f.worktree.path().join(".exec/plans"))
                .unwrap()
                .count()
                == 0
        }
    );
}
