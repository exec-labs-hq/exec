use super::regressions::fixture;
use super::*;

#[test]
fn antigravity_fork_uses_the_readable_full_transcript() {
    let (daemon, _root) = fixture();
    let services = &daemon.services;
    services
        .store
        .set_harness_enabled("u", "antigravity", true, 1)
        .unwrap();
    let home = catalog::home(services).unwrap();
    let cwd = home.join("worktree");
    std::fs::create_dir_all(cwd.join(".git")).unwrap();
    let db = providers::antigravity::db_path(&home);
    std::fs::create_dir_all(db.parent().unwrap()).unwrap();
    let connection = services.store.lock_connection().unwrap();
    connection
        .execute("ATTACH DATABASE ?1 AS native", [db.display().to_string()])
        .unwrap();
    connection.execute_batch("CREATE TABLE native.conversation_summaries(conversation_id TEXT,title TEXT,workspace_uris TEXT,last_modified_time TEXT);").unwrap();
    connection.execute("INSERT INTO native.conversation_summaries VALUES('ag-fork','Fix layout',?1,datetime('now'))", [format!("[\"file://{}\"]", cwd.display())]).unwrap();
    connection.execute_batch("DETACH DATABASE native").unwrap();
    drop(connection);
    let logs = home.join(".gemini/antigravity-cli/brain/ag-fork/.system_generated/logs");
    std::fs::create_dir_all(&logs).unwrap();
    std::fs::write(logs.join("transcript.jsonl"), "PARTIAL_HISTORY").unwrap();
    std::fs::write(
        logs.join("transcript_full.jsonl"),
        "USER_CONTEXT\nASSISTANT_CONTEXT\nTOOL_INPUT\nTOOL_OUTPUT",
    )
    .unwrap();
    let snapshot = catalog::snapshot_or_build(services, "u", "all", Some("t".into())).unwrap();
    let row = snapshot
        .rows
        .iter()
        .find(|r| r.native_session_id.as_deref() == Some("ag-fork"))
        .unwrap();
    let outcome = source_path(
        services,
        "u",
        "all".into(),
        row.token.clone(),
        Some("t".into()),
    )
    .expect("Antigravity history was not loaded");
    let text = std::fs::read_to_string(outcome.source_path.unwrap()).unwrap();
    assert!(
        text.contains("USER_CONTEXT")
            && text.contains("ASSISTANT_CONTEXT")
            && text.contains("TOOL_INPUT")
            && text.contains("TOOL_OUTPUT")
    );
    assert!(!text.contains("PARTIAL_HISTORY"));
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
fn custom_terminal_forks_keep_the_qualified_id_and_enforce_availability() {
    let (daemon, _root) = fixture();
    let services = &daemon.services;
    let id = "terminal:custom:fork-agent";
    services
        .store
        .upsert_terminal_agent_definition(
            "u",
            &exec_domain::store::StoredTerminalAgent {
                id: id.into(),
                label: "My agent".into(),
                description: None,
                program: "/bin/cat".into(),
                launch_args_json: "[]".into(),
                probe_args_json: "[]".into(),
                enabled: true,
                verified_at: Some(1),
                verified_version: None,
                schema_version: 1,
                created_at: 1,
                updated_at: 1,
            },
        )
        .unwrap();
    let snapshot = catalog::snapshot_or_build(services, "u", "all", Some("t".into())).unwrap();
    let row = snapshot
        .rows
        .iter()
        .find(|r| r.conversation_id.as_deref() == Some("c"))
        .unwrap();
    let args = || super::super::ContinueArgs {
        repository_id: "all".into(),
        session_id: row.token.clone(),
        destination_agent_id: id.into(),
        thread_id: Some("t".into()),
    };
    let outcome = super::super::resume::continue_session(services, "u", args())
        .expect("custom destination was refused");
    match outcome {
        exec_domain::agent_sessions::types::AgentSessionContinueOutcome::Terminal {
            agent_id,
            agent_name,
            ..
        } => {
            assert_eq!(agent_id, id);
            assert_eq!(agent_name, "My agent");
        }
        _ => panic!("expected a fresh terminal destination"),
    }
    services
        .store
        .set_terminal_agent_definition_enabled("u", id, false, 2)
        .unwrap();
    assert!(super::super::resume::continue_session(services, "u", args()).is_err());
    assert!(super::super::resume::continue_session(services, "other-user", args()).is_err());
}
