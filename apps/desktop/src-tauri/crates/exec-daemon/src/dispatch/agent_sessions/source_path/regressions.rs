use super::*;
use exec_domain::store::ledger::{AppendItem, ContentOrigin, ItemKind, ItemSource};

pub(super) fn fixture() -> (crate::boot::Daemon, tempfile::TempDir) {
    let root = tempfile::tempdir().unwrap();
    let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    daemon.services.store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('r','u','R','local','/tmp','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('t','r','u','T',1,1,1,'b','/tmp');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at) VALUES('c','t','u','C','codex','generated','idle',1,1);"
    ).unwrap();
    daemon
        .services
        .store
        .set_harness_enabled("u", "codex", true, 1)
        .unwrap();
    daemon
        .services
        .store
        .append_item(AppendItem {
            id: "user",
            conversation_id: "c",
            user_id: "u",
            source: ItemSource::User,
            kind: ItemKind::UserMessage,
            native_event_id: None,
            turn_id: None,
            parent_item_id: None,
            content_origin: ContentOrigin::HumanProvided,
            rights_basis: "user_authored",
            text_content: Some("FULL_HISTORY_SENTINEL"),
            payload_json: None,
            now: 1,
        })
        .unwrap();
    (daemon, root)
}

#[test]
fn failed_managed_export_never_forks_with_only_a_title() {
    let (daemon, _root) = fixture();
    let services = &daemon.services;
    std::fs::write(
        services.private_roots.root.join("handoffs"),
        "not a directory",
    )
    .unwrap();
    assert!(source_path(services, "u", "all".into(), "c".into(), Some("t".into())).is_err());
}

#[test]
fn catalog_continuation_can_fork_a_ledger_only_managed_session() {
    let (daemon, _root) = fixture();
    let services = &daemon.services;
    let snapshot = catalog::snapshot_or_build(services, "u", "all", Some("t".into())).unwrap();
    let row = snapshot
        .rows
        .iter()
        .find(|r| r.conversation_id.as_deref() == Some("c"))
        .unwrap();
    let outcome = super::super::resume::continue_session(
        services,
        "u",
        super::super::ContinueArgs {
            repository_id: "all".into(),
            session_id: row.token.clone(),
            destination_agent_id: "chat:codex".into(),
            thread_id: Some("t".into()),
        },
    );
    assert!(
        outcome.is_ok(),
        "ledger-only source was refused: {outcome:?}"
    );
    assert!(
        exec_domain::agent_sessions::catalog::page(&snapshot, None, None)
            .rows
            .iter()
            .find(|r| r.id == row.token)
            .unwrap()
            .can_continue
    );
}

#[test]
fn deleted_native_transcript_is_not_returned_as_usable_history() {
    let (daemon, _root) = fixture();
    let services = &daemon.services;
    let home = catalog::home(services).unwrap();
    let cwd = home.join("worktree");
    std::fs::create_dir_all(cwd.join(".git")).unwrap();
    services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET worktree_path=?1 WHERE id='t'",
            [cwd.display().to_string()],
        )
        .unwrap();
    let path = home.join(".codex/sessions/rollout-native-1.jsonl");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, format!("{{\"type\":\"session_meta\",\"payload\":{{\"id\":\"native-1\",\"cwd\":\"{}\",\"timestamp\":\"2026-10-04T10:00:00Z\"}}}}\n{{\"type\":\"event_msg\",\"payload\":{{\"type\":\"user_message\",\"message\":\"Fix layout\"}}}}\n", cwd.display())).unwrap();
    let snapshot = catalog::snapshot_or_build(services, "u", "all", Some("t".into())).unwrap();
    let row = snapshot
        .rows
        .iter()
        .find(|r| r.native_session_id.as_deref() == Some("native-1"))
        .unwrap();
    std::fs::remove_file(&path).unwrap();
    assert!(source_path(
        services,
        "u",
        "all".into(),
        row.token.clone(),
        Some("t".into())
    )
    .is_err());
}

#[test]
fn database_backed_source_supplies_a_full_transcript_file() {
    let (daemon, _root) = fixture();
    let services = &daemon.services;
    services
        .store
        .set_harness_enabled("u", "opencode", true, 1)
        .unwrap();
    let home = catalog::home(services).unwrap();
    let cwd = home.join("worktree");
    std::fs::create_dir_all(cwd.join(".git")).unwrap();
    let db = providers::opencode::db_path(&home);
    std::fs::create_dir_all(db.parent().unwrap()).unwrap();
    let connection = services.store.lock_connection().unwrap();
    connection
        .execute("ATTACH DATABASE ?1 AS native", [db.display().to_string()])
        .unwrap();
    connection.execute_batch(
        "CREATE TABLE native.session(id TEXT PRIMARY KEY,directory TEXT,title TEXT,time_updated INTEGER);
         CREATE TABLE native.message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,data TEXT);
         CREATE TABLE native.part(id TEXT PRIMARY KEY,message_id TEXT,session_id TEXT,time_created INTEGER,data TEXT);
         INSERT INTO native.message VALUES('m1','ses_fork',1,'{\"role\":\"user\"}');
         INSERT INTO native.message VALUES('m2','ses_fork',2,'{\"role\":\"assistant\"}');
         INSERT INTO native.part VALUES('p1','m1','ses_fork',1,'{\"type\":\"text\",\"text\":\"USER_CONTEXT\"}');
         INSERT INTO native.part VALUES('p2','m2','ses_fork',2,'{\"type\":\"tool\",\"state\":{\"input\":\"TOOL_INPUT\",\"output\":\"TOOL_OUTPUT\"}}');"
    ).unwrap();
    connection
        .execute(
            "INSERT INTO native.session VALUES('ses_fork',?1,'OpenCode task',?2)",
            (cwd.display().to_string(), services.now_ms()),
        )
        .unwrap();
    connection.execute_batch("DETACH DATABASE native").unwrap();
    drop(connection);
    let snapshot = catalog::snapshot_or_build(services, "u", "all", Some("t".into())).unwrap();
    let row = snapshot
        .rows
        .iter()
        .find(|r| r.native_session_id.as_deref() == Some("ses_fork"))
        .unwrap();
    let outcome = source_path(
        services,
        "u",
        "all".into(),
        row.token.clone(),
        Some("t".into()),
    )
    .unwrap();
    let path = outcome
        .source_path
        .expect("fork only provided an export command, not history");
    let text = std::fs::read_to_string(path).unwrap();
    assert!(
        text.contains("USER_CONTEXT")
            && text.contains("TOOL_INPUT")
            && text.contains("TOOL_OUTPUT")
    );
}
