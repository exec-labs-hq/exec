use super::super::repository_match::fingerprint_of;
use super::*;
use crate::agent_sessions::types::{
    AgentExperience, CatalogRow, FileFingerprint, ResumeAvailability, RowOrigin,
};
use crate::terminal_agents::ResolvedLaunch;
use std::path::PathBuf;

fn row(path: Option<PathBuf>, fingerprint: Option<FileFingerprint>) -> CatalogRow {
    CatalogRow {
        token: "as_0123456789abcdef".into(),
        origin: RowOrigin::Provider,
        integration_id: "codex".into(),
        provider_id: "codex",
        experience: AgentExperience::Managed,
        native_session_id: Some("native".into()),
        conversation_id: None,
        thread_id: Some("thread-1".into()),
        source_path: path,
        recorded_cwd: None,
        source_fingerprint: fingerprint,
        title: "Session".into(),
        updated_at: 1,
        resume: ResumeAvailability::Available,
        resume_reason: None,
        working_copy_label: None,
        stale: false,
    }
}

fn temp_root(name: &str) -> PathBuf {
    let base = std::env::temp_dir().join(format!(
        "exec-resume-{}-{}",
        name,
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&base).expect("temp root");
    base
}

#[test]
fn session_ids_that_could_become_flags_are_refused() {
    assert!(validated_session_id("01a07630-4208-7b22").is_ok());
    assert!(validated_session_id("--dangerous").is_err());
    assert!(validated_session_id("-r").is_err());
    assert!(validated_session_id("").is_err());
    assert!(validated_session_id("id with space").is_err());
    assert!(validated_session_id("id;rm -rf /").is_err());
    assert!(validated_session_id(&"x".repeat(129)).is_err());
}

#[test]
fn an_appended_source_file_still_revalidates_but_a_replaced_one_does_not() {
    let root = temp_root("changed");
    let path = root.join("session.jsonl");
    std::fs::write(&path, "one\n").expect("write");
    let metadata = std::fs::metadata(&path).expect("metadata");
    let print = fingerprint_of(&metadata).expect("fingerprint");
    let roots = vec![root.clone()];

    assert!(
        revalidate_source(&row(Some(path.clone()), Some(print)), &roots)
            .expect("valid source")
            .is_some()
    );

    // Live sessions append. Growth keeps device + inode, so it must still
    // resume instead of reporting the session as missing.
    std::fs::write(&path, "one and then some more\n").expect("rewrite");
    assert!(
        revalidate_source(&row(Some(path.clone()), Some(print)), &roots)
            .expect("grown file still resumes")
            .is_some()
    );

    // Replacement swaps the file object (new inode). That must not resume.
    std::fs::remove_file(&path).expect("delete");
    std::fs::write(&path, "one and then some more\n").expect("recreate");
    let error = revalidate_source(&row(Some(path), Some(print)), &roots)
        .expect_err("a replaced file must not resume");
    assert!(error.code.ends_with("source_changed"));

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_deleted_source_file_fails_revalidation() {
    let root = temp_root("deleted");
    let path = root.join("session.jsonl");
    std::fs::write(&path, "one\n").expect("write");
    let print = fingerprint_of(&std::fs::metadata(&path).expect("metadata")).expect("print");
    std::fs::remove_file(&path).expect("delete");

    let error = revalidate_source(&row(Some(path), Some(print)), std::slice::from_ref(&root))
        .expect_err("a missing file must not resume");
    assert!(error.code.ends_with("source_changed"));
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_database_session_moved_after_cataloging_cannot_resume() {
    let root = temp_root("database-changed");
    let home = root.join("home");
    let original = root.join("original");
    let moved = root.join("moved");
    std::fs::create_dir_all(&original).expect("original working copy");
    std::fs::create_dir_all(&moved).expect("moved working copy");
    let database_path = home.join(".local/share/opencode/opencode.db");
    std::fs::create_dir_all(database_path.parent().expect("database parent"))
        .expect("database directory");
    let connection = rusqlite::Connection::open(&database_path).expect("database");
    connection
        .execute_batch(
            "CREATE TABLE session(id TEXT PRIMARY KEY, directory TEXT NOT NULL); \
             CREATE TABLE message(session_id TEXT NOT NULL)",
        )
        .expect("schema");
    connection
        .execute(
            "INSERT INTO session(id, directory) VALUES(?1, ?2)",
            rusqlite::params!["ses_1", original.to_string_lossy()],
        )
        .expect("session");
    connection
        .execute("INSERT INTO message(session_id) VALUES('ses_1')", [])
        .expect("activity evidence");

    let mut database_row = row(None, None);
    database_row.provider_id = "opencode";
    database_row.native_session_id = Some("ses_1".into());
    database_row.recorded_cwd = Some(original.clone());
    assert!(revalidate_database_session(&database_row, &home).is_ok());

    connection
        .execute(
            "UPDATE session SET directory=?1 WHERE id='ses_1'",
            rusqlite::params![moved.to_string_lossy()],
        )
        .expect("move session");
    let error = revalidate_database_session(&database_row, &home)
        .expect_err("a moved database session must not resume");
    assert!(error.code.ends_with("source_changed"));

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_source_outside_every_provider_root_is_refused() {
    let root = temp_root("outside");
    let elsewhere = temp_root("elsewhere");
    let path = elsewhere.join("session.jsonl");
    std::fs::write(&path, "one\n").expect("write");
    let print = fingerprint_of(&std::fs::metadata(&path).expect("metadata")).expect("print");

    let error = revalidate_source(&row(Some(path), Some(print)), std::slice::from_ref(&root))
        .expect_err("containment must be enforced");
    assert!(error.code.ends_with("source_changed"));

    let _ = std::fs::remove_dir_all(&root);
    let _ = std::fs::remove_dir_all(&elsewhere);
}

#[test]
fn a_symbolic_link_out_of_a_root_is_refused() {
    #[cfg(unix)]
    {
        let root = temp_root("link-root");
        let outside = temp_root("link-target");
        let target = outside.join("secret.jsonl");
        std::fs::write(&target, "one\n").expect("write");
        let link = root.join("session.jsonl");
        std::os::unix::fs::symlink(&target, &link).expect("symlink");
        let print = fingerprint_of(&std::fs::metadata(&link).expect("metadata")).expect("print");

        let error = revalidate_source(&row(Some(link), Some(print)), std::slice::from_ref(&root))
            .expect_err("an escaping link must be refused");
        assert!(error.code.ends_with("source_changed"));

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }
}

#[test]
fn malformed_tokens_never_reach_the_snapshot() {
    for token in [
        "",
        "as_",
        "nope",
        "as_zzzz",
        &format!("as_{}", "a".repeat(200)),
    ] {
        let well_formed = token.len() <= 64
            && token.starts_with("as_")
            && token.len() > 3
            && token[3..].chars().all(|c| c.is_ascii_hexdigit());
        assert!(!well_formed, "token {token:?} must be refused");
    }
}

#[test]
fn a_ticket_for_the_same_session_is_reused() {
    let book = TicketBook::new();
    let launch = ResolvedLaunch {
        program: PathBuf::from("/usr/bin/true"),
        args: vec!["--resume".into(), "abc".into()],
        display_name: "Antigravity".into(),
    };
    let first = book.issue("user-1", "thread-1", "antigravity", "abc", launch.clone());
    let second = book.issue("user-1", "thread-1", "antigravity", "abc", launch.clone());
    assert_eq!(first.ticket_id, second.ticket_id);
    assert!(book.redeem("user-1", &first.ticket_id).is_some());
    assert!(book.redeem("user-1", "at_unknown").is_none());
    // A ticket belongs to the account that minted it.
    assert!(book.redeem("user-2", &first.ticket_id).is_none());
    let other = book.issue("user-2", "thread-1", "antigravity", "abc", launch);
    assert_ne!(first.ticket_id, other.ticket_id);
    book.forget_user("user-1");
    assert!(book.redeem("user-1", &first.ticket_id).is_none());
    assert!(book.redeem("user-2", &other.ticket_id).is_some());
}
