use super::*;

fn fixture_store() -> Store {
    let store = Store::open_in_memory().unwrap();
    store.lock_connection().unwrap().execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','a@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Sandbox','local','/fixture-repo','main',1,1);
             INSERT INTO threads(id,user_id,repository_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
               VALUES('thread-1','user-1','repo-1','Sandbox',1,1,1,'sandbox','/fixture','repository');"
        ).unwrap();
    store
        .create_conversation_binding(NewConversationBinding {
            id: "conversation-1",
            thread_id: "thread-1",
            user_id: "user-1",
            title: "Sandbox",
            title_source: "generated",
            harness_id: "codex",
            selected_model_id: None,
            adapter_version: Some("sandbox-podman-v1"),
            transcript_protocol: "v2",
            now: 1,
        })
        .unwrap();
    store
}

#[test]
fn each_accepted_sandbox_prompt_has_its_own_durable_turn() {
    let store = fixture_store();
    for (prompt, now) in [
        (SandboxPrompt::Human("Write a summary"), 2),
        (SandboxPrompt::WorkerBrief("Refine the summary"), 3),
    ] {
        record_prompt_turn(
            &store,
            "user-1",
            "conversation-1",
            "codex",
            None,
            prompt,
            now,
        )
        .unwrap();
    }
    let turns = store
        .conversation_turns("user-1", "conversation-1")
        .unwrap();
    assert_eq!(turns.len(), 2);
    assert_ne!(turns[0].id, turns[1].id);
    let items = store
        .conversation_timeline("user-1", "conversation-1", 0, 10)
        .unwrap();
    let origins: Vec<_> = items
        .iter()
        .filter(|item| item.kind == "user_message")
        .map(|item| item.content_origin.as_str())
        .collect();
    assert_eq!(origins, ["human_provided", "system_generated"]);
}

#[test]
fn sandbox_fixture_agent() {
    use std::io::Write;
    let Ok(mode) = std::env::var("EXEC_TEST_SANDBOX_AGENT_FIXTURE") else {
        return;
    };
    std::io::stdout()
        .write_all(b"First fixture chunk. ")
        .unwrap();
    std::io::stderr()
        .write_all(b"Internal fixture diagnostics.")
        .unwrap();
    std::io::stdout()
        .write_all(b"Second fixture chunk.\n")
        .unwrap();
    std::io::stdout().flush().unwrap();
    if mode == "cancel" {
        std::thread::sleep(std::time::Duration::from_secs(30));
    }
    std::process::exit(if mode == "failure" { 7 } else { 0 });
}

#[tokio::test]
async fn sandbox_agent_output_and_exit_settle_the_normal_turn_ledger() {
    let store = Arc::new(fixture_store());
    let runtime = tokio::runtime::Handle::current();
    for (mode, expected_state) in [
        ("success", "completed"),
        ("failure", "failed"),
        ("cancel", "cancelled"),
    ] {
        let now = chrono::Utc::now();
        let turn_id = record_prompt_turn(
            &store,
            "user-1",
            "conversation-1",
            "codex",
            None,
            SandboxPrompt::Human("A normal sandbox task"),
            now.timestamp(),
        )
        .unwrap();
        let recorder = TurnLedger {
            store: store.clone(),
            user_id: "user-1".into(),
            conversation_id: "conversation-1".into(),
            turn_id: turn_id.clone(),
            events: None,
        };
        let mut process = std::process::Command::new(std::env::current_exe().unwrap());
        process
            .args([
                "--exact",
                "sandbox::ledger::tests::sandbox_fixture_agent",
                "--nocapture",
            ])
            .env("EXEC_TEST_SANDBOX_AGENT_FIXTURE", mode);
        let check = super::super::turn_process::SandboxTurn::start(
            &runtime,
            process,
            recorder,
            now.timestamp_millis() + 4_000,
        )
        .unwrap();
        if mode == "cancel" {
            check.request_stop();
        }
        assert!(check.join().await, "could not join fixture mode {mode}");
        let turns = store
            .conversation_turns("user-1", "conversation-1")
            .unwrap();
        let saved = turns.iter().find(|turn| turn.id == turn_id).unwrap();
        assert_eq!(saved.terminal_state.as_deref(), Some(expected_state));
        let items = store
            .conversation_timeline("user-1", "conversation-1", 0, 30)
            .unwrap();
        if mode != "cancel" {
            assert!(items
                .iter()
                .any(|item| item.turn_id.as_deref() == Some(&turn_id)
                    && item.kind == "assistant_message"
                    && item.text_content.as_deref().is_some_and(|text| {
                        text.contains("First fixture chunk. Second fixture chunk.")
                            && !text.contains("Internal fixture diagnostics.")
                    })));
        }
        if mode == "failure" {
            assert!(items
                .iter()
                .any(|item| item.turn_id.as_deref() == Some(&turn_id)
                    && item.kind == "error"
                    && item.text_content.as_deref()
                        == Some("The sandbox agent exited unsuccessfully.")));
        }
    }
}

struct NoControls;

impl crate::capabilities::SessionControl for NoControls {
    fn request_credential(&self, _: String, _: u64, _: i64) -> bool {
        false
    }

    fn request_shell_effect(&self, _: String, _: u64, _: crate::wire::WireShellEffect) -> bool {
        false
    }
}

#[tokio::test]
async fn sandbox_live_output_is_visible_only_to_the_current_owner_before_exit() {
    use std::time::Duration;

    let store = Arc::new(fixture_store());
    let now = chrono::Utc::now();
    let turn_id = record_prompt_turn(
        &store,
        "user-1",
        "conversation-1",
        "codex",
        None,
        super::super::prompts::SandboxPrompt::Human("A normal sandbox task"),
        now.timestamp(),
    )
    .unwrap();

    let sessions = crate::capabilities::SessionAuthority::new();
    let subscribers = crate::subscribers::SubscriberRegistry::new();
    let owner = subscribers.register("owner");
    let bystander = subscribers.register("bystander");
    let signed_out = subscribers.register("signed-out");
    let principal = |user: &str| exec_domain::VerifiedPrincipal {
        user_id: user.into(),
        organization_id: None,
        organization_role: None,
    };
    sessions.bind(
        "owner".into(),
        Some(principal("user-1")),
        13,
        Arc::new(NoControls),
    );
    sessions.mark_responder("owner");
    sessions.bind(
        "bystander".into(),
        Some(principal("user-2")),
        14,
        Arc::new(NoControls),
    );
    sessions.bind("signed-out".into(), None, 15, Arc::new(NoControls));
    let events = super::super::SandboxEvents::new(sessions, subscribers);
    let ledger = TurnLedger {
        store: store.clone(),
        user_id: "user-1".into(),
        conversation_id: "conversation-1".into(),
        turn_id: turn_id.clone(),
        events: Some(events),
    };
    let mut process = std::process::Command::new(std::env::current_exe().unwrap());
    process
        .args([
            "--exact",
            "sandbox::ledger::tests::sandbox_fixture_agent",
            "--nocapture",
        ])
        .env("EXEC_TEST_SANDBOX_AGENT_FIXTURE", "cancel");
    let check = super::super::turn_process::SandboxTurn::start(
        &tokio::runtime::Handle::current(),
        process,
        ledger,
        now.timestamp_millis() + 5_000,
    )
    .unwrap();
    let receive = tokio::task::spawn_blocking({
        let owner = owner.clone();
        move || loop {
            let events = owner.drain_blocking();
            if events.is_empty() {
                break None;
            }
            if let Some(event) = events.into_iter().find(|event| {
                event.payload["event"]["text"]
                    .as_str()
                    .is_some_and(|text| text.contains("First fixture chunk"))
            }) {
                break Some(event);
            }
        }
    });
    let live = tokio::time::timeout(Duration::from_secs(2), receive).await;
    let still_running = check.is_running();
    owner.close();
    check.request_stop();
    assert!(check.join().await);
    let event = live
        .expect("owner should see the delta before subprocess exit")
        .unwrap()
        .unwrap();
    assert!(still_running);
    assert_eq!(event.payload["sessionId"], "conversation-1");
    assert_eq!(event.payload["execTurnId"], turn_id);
    assert_eq!(event.owner.unwrap().session_epoch, 13);
    bystander.close();
    signed_out.close();
    assert!(bystander.drain_blocking().is_empty());
    assert!(signed_out.drain_blocking().is_empty());
}
