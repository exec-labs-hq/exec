use super::PublicUser;
use super::*;

pub fn user() -> PublicUser {
    PublicUser {
        id: "user-1".into(),
        email: "dev@example.com".into(),
        email_verified: true,
        display_name: "Dev".into(),
        given_name: "D".into(),
        family_name: "Ev".into(),
        avatar_url: String::new(),
    }
}

/// A store with one user and one Harness Host conversation, so voice rows
/// have parents to reference and foreign keys are exercised rather than
/// bypassed.
pub fn store_with_conversation() -> Store {
    let store = Store::open_in_memory().unwrap();
    store.upsert_user(&user()).unwrap();
    let connection = store.connection.lock().unwrap();
    connection
        .execute_batch(
            "INSERT INTO repositories(id,user_id,name,origin,created_at,updated_at,path,base_branch) \
               VALUES('repository-1','user-1','exec','local',1,1,'/tmp/exec','main'); \
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) \
               VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'thread-1','/tmp/thread-1'); \
             INSERT INTO conversations( \
               id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at \
             ) VALUES( \
               'conversation-1','thread-1','user-1','Conversation','codex','generated','ready',1,1 \
             );",
        )
        .unwrap();
    drop(connection);
    store
}

#[test]
fn observation_lookup_keeps_a_tombstoned_project_hidden_from_workspace_state() {
    let store = store_with_conversation();
    store
        .soft_delete_repository("user-1", "repository-1")
        .expect("tombstone repository");

    assert!(store
        .repository("user-1", "repository-1")
        .expect("workspace lookup")
        .is_none());
    assert!(store
        .load_workspace("user-1")
        .expect("workspace")
        .repositories
        .is_empty());

    // The singular lookup still resolves a tombstone: its path is a safe
    // identity-matching target while the checkout exists.
    let observed = store
        .observation_repository("user-1", "repository-1")
        .expect("observation lookup")
        .expect("tombstoned repository remains a safe observation target");
    assert_eq!(observed.id, "repository-1");
    // The All Projects listing excludes it, so its name never resurfaces in
    // a report after the person deleted the project.
    assert!(store
        .observation_repositories("user-1")
        .expect("all observation targets")
        .is_empty());
}

#[test]
fn all_agent_sessions_keep_active_exec_history_but_not_deleted_history() {
    let store = store_with_conversation();
    {
        let connection = store.connection.lock().expect("store connection");
        connection
            .execute(
                "INSERT INTO conversation_items( \
                   id,conversation_id,user_id,sequence,source,kind,content_origin,created_at \
                 ) VALUES( \
                   'item-1','conversation-1','user-1',1,'user','user_message','human_provided',1 \
                 )",
                [],
            )
            .expect("conversation item");
    }

    let (active, truncated) = store
        .all_agent_session_conversations("user-1", 10)
        .expect("all active conversations");
    assert!(!truncated);
    assert_eq!(active.len(), 1);
    assert_eq!(active[0].conversation_id, "conversation-1");
    assert!(store
        .active_repository_thread("user-1", "thread-1")
        .expect("active thread")
        .is_some());

    store
        .soft_delete_repository("user-1", "repository-1")
        .expect("tombstone repository");

    assert!(store
        .all_agent_session_conversations("user-1", 10)
        .expect("deleted conversations stay hidden")
        .0
        .is_empty());
    assert!(store
        .active_repository_thread("user-1", "thread-1")
        .expect("deleted thread lookup")
        .is_none());
}

#[test]
fn implementation_worktree_claim_replaces_an_archiving_workspace_and_releases_after_archive() {
    let store = store_with_conversation();
    assert_eq!(
        store
            .claim_plan_implementation_worktree("user-1", "plan-1", "missing-thread", "rev-1")
            .expect_err("an unknown thread is not an active-claim conflict"),
        PlanImplementationWorktreeClaimError::ThreadUnavailable,
    );
    let claimed = store
        .claim_plan_implementation_worktree("user-1", "plan-1", "thread-1", "rev-1")
        .unwrap();
    assert_eq!(claimed.plan_id, "plan-1");
    assert_eq!(claimed.confirmed_plan_revision_id, "rev-1");
    assert_eq!(
        store
            .plan_implementation_worktree("user-1", "plan-1")
            .unwrap(),
        Some(claimed.clone()),
        "a retry can discover the same workspace after a later admission failure",
    );

    // Older clients stored a canonical path from renderer input. A repeat
    // claim derives the raw authoritative thread path and repairs that
    // legacy value instead of comparing two platform-specific spellings.
    {
        let connection = store.connection.lock().unwrap();
        connection
            .execute(
                "UPDATE plan_implementation_worktrees SET worktree_path='\\\\?\\C:\\Users\\agent\\thread-1' \
                 WHERE user_id='user-1' AND plan_id='plan-1'",
                [],
            )
            .unwrap();
    }

    let refreshed = store
        .claim_plan_implementation_worktree("user-1", "plan-1", "thread-1", "rev-2")
        .unwrap();
    assert_eq!(refreshed.created_at, claimed.created_at);
    assert_eq!(refreshed.confirmed_plan_revision_id, "rev-2");
    assert_eq!(refreshed.worktree_path, "/tmp/thread-1");
    assert_eq!(
        store
            .plan_implementation_worktree("user-1", "plan-1")
            .unwrap()
            .expect("an active claim remains readable")
            .worktree_path,
        "/tmp/thread-1",
    );

    store.mark_thread_archiving("user-1", "thread-1").unwrap();
    assert_eq!(
        store
            .plan_implementation_worktree("user-1", "plan-1")
            .unwrap(),
        None,
        "the reader treats an archiving workspace as unusable",
    );
    {
        let connection = store.connection.lock().unwrap();
        connection
            .execute(
                "INSERT INTO threads( \
                   id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,state,kind \
                 ) VALUES( \
                   'thread-2','repository-1','user-1','Retry workspace',2,2,2,'thread-2','/tmp/thread-2','active','repository' \
                 )",
                [],
            )
            .unwrap();
    }
    let replacement = store
        .claim_plan_implementation_worktree("user-1", "plan-1", "thread-2", "rev-3")
        .unwrap();
    assert_eq!(replacement.thread_id, "thread-2");
    assert_eq!(replacement.worktree_path, "/tmp/thread-2");
    assert_eq!(
        store
            .plan_implementation_worktree("user-1", "plan-1")
            .unwrap(),
        Some(replacement.clone()),
        "the writer replaces exactly the claim the reader cannot reuse",
    );

    store
        .finish_thread_archive("user-1", "thread-1", "archive-1", 2)
        .unwrap();
    assert_eq!(
        store
            .plan_implementation_worktree("user-1", "plan-1")
            .unwrap(),
        Some(replacement),
        "archiving the old workspace cannot erase the replacement claim",
    );

    store.mark_thread_archiving("user-1", "thread-2").unwrap();
    store
        .finish_thread_archive("user-1", "thread-2", "archive-2", 3)
        .unwrap();
    assert_eq!(
        store
            .plan_implementation_worktree("user-1", "plan-1")
            .unwrap(),
        None
    );
}

#[test]
fn implementation_worktree_recovery_never_releases_an_active_claim() {
    let store = store_with_conversation();
    store
        .claim_plan_implementation_worktree("user-1", "plan-1", "thread-1", "rev-1")
        .unwrap();
    assert!(!store
        .release_unusable_plan_implementation_worktree("user-1", "plan-1")
        .unwrap());

    store.mark_thread_archiving("user-1", "thread-1").unwrap();
    assert!(store
        .release_unusable_plan_implementation_worktree("user-1", "plan-1")
        .unwrap());
    assert_eq!(
        store
            .plan_implementation_worktree("user-1", "plan-1")
            .unwrap(),
        None
    );
}

#[test]
fn harness_enablement_is_explicit_and_does_not_discard_executable_overrides() {
    let store = Store::open_in_memory().unwrap();
    store.upsert_user(&user()).unwrap();

    assert!(store.enabled_harness_ids("user-1").unwrap().is_empty());
    store
        .set_harness_executable_path("user-1", "codex", Some("/opt/tools/codex"), 1)
        .unwrap();
    store
        .set_harness_enabled("user-1", "codex", true, 2)
        .unwrap();
    assert!(store
        .enabled_harness_ids("user-1")
        .unwrap()
        .contains("codex"));

    store
        .set_harness_enabled("user-1", "codex", false, 3)
        .unwrap();
    assert!(!store
        .enabled_harness_ids("user-1")
        .unwrap()
        .contains("codex"));
    assert_eq!(
        store
            .harness_executable_paths("user-1")
            .unwrap()
            .get("codex")
            .map(String::as_str),
        Some("/opt/tools/codex"),
        "disabling composer visibility must preserve the configured executable",
    );
}

#[test]
fn interrupted_archive_with_removed_worktree_is_finalized_on_startup() {
    let store = Store::open_in_memory().unwrap();
    store.upsert_user(&user()).unwrap();
    let worktree = std::env::temp_dir().join(format!("exec-archive-{}", uuid::Uuid::new_v4()));
    let connection = store.connection.lock().unwrap();
    connection
        .execute_batch(&format!(
            "INSERT INTO repositories(id,user_id,name,origin,created_at,updated_at,path,base_branch) \
               VALUES('repository-1','user-1','exec','local',1,1,'/tmp/exec','main'); \
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) \
               VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'thread-1','{}','repository');",
            worktree.display()
        ))
        .unwrap();
    drop(connection);

    store.mark_thread_archiving("user-1", "thread-1").unwrap();
    store
        .checkpoint_thread_archive_commit("user-1", "thread-1", "archive-commit")
        .unwrap();
    store.recover_interrupted_archives().unwrap();

    let state: (String, Option<String>) = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT state,archive_commit FROM threads WHERE id='thread-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(state, ("archived".into(), Some("archive-commit".into())));
}

#[test]
fn file_store_uses_full_wal_durability_without_reader_owned_checkpoints() {
    let root = std::env::temp_dir().join(format!("exec-store-durability-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let store = Store::open(&root.join("exec.db")).unwrap();
    let connection = store.connection.lock().unwrap();
    let journal_mode: String = connection
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .unwrap();
    let synchronous: i64 = connection
        .query_row("PRAGMA synchronous", [], |row| row.get(0))
        .unwrap();
    let auto_checkpoint: i64 = connection
        .query_row("PRAGMA wal_autocheckpoint", [], |row| row.get(0))
        .unwrap();
    assert_eq!(journal_mode, "wal");
    assert_eq!(synchronous, 2);
    assert_eq!(auto_checkpoint, 0);
    drop(connection);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn shutdown_checkpoint_truncates_the_write_ahead_log() {
    // With autocheckpoint disabled the -wal file only ever collapses on the
    // explicit shutdown checkpoint. Prove a populated log is truncated back
    // to zero bytes so a clean quit does not strand the log and its shared
    // memory for the next launch to recover.
    let root = std::env::temp_dir().join(format!("exec-store-checkpoint-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let database = root.join("exec.db");
    let wal = root.join("exec.db-wal");

    let store = Store::open(&database).unwrap();
    store.upsert_user(&user()).unwrap();

    let wal_before = std::fs::metadata(&wal)
        .expect("a committed write must create the -wal file")
        .len();
    assert!(
        wal_before > 0,
        "a committed write with autocheckpoint disabled must leave frames in -wal",
    );

    store.checkpoint_wal_for_shutdown();

    let wal_after = std::fs::metadata(&wal)
        .expect("the -wal file remains after a TRUNCATE checkpoint")
        .len();
    assert_eq!(
        wal_after, 0,
        "the shutdown checkpoint must truncate -wal back to zero bytes",
    );

    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_usage_event_is_idempotent_on_request_id_so_the_outbox_drain_can_retry() {
    // Postgres is the billing system of record; this table is an outbox.
    // A drain that retries after a partial failure must not double-bill, and
    // the local mirror must reject the duplicate the same way the server's
    // UNIQUE(request_id) does.
    let store = store_with_conversation();
    let connection = store.connection.lock().unwrap();
    connection
        .execute_batch(
            "INSERT INTO usage_events(id,request_id,user_id,capability,path,provider,status,\
               total_cost_usd,created_at,updated_at) \
               VALUES('usage-1','request-1','user-1','realtime','direct','openai','ok',\
               '0.01337000',1,1);",
        )
        .unwrap();

    let duplicate = connection.execute_batch(
        "INSERT INTO usage_events(id,request_id,user_id,capability,path,provider,status,\
           total_cost_usd,created_at,updated_at) \
           VALUES('usage-2','request-1','user-1','realtime','direct','openai','ok',\
           '0.01337000',2,2);",
    );
    assert!(
        duplicate.is_err(),
        "a repeated request_id must not create a second charge"
    );

    // Idempotent drain: the same statement the reconciler uses must be a
    // no-op rather than an error.
    connection
        .execute_batch(
            "INSERT INTO usage_events(id,request_id,user_id,capability,path,provider,status,\
               total_cost_usd,created_at,updated_at) \
               VALUES('usage-2','request-1','user-1','realtime','direct','openai','ok',\
               '0.01337000',2,2) ON CONFLICT(request_id) DO NOTHING;",
        )
        .unwrap();
    let rows: i64 = connection
        .query_row("SELECT COUNT(*) FROM usage_events", [], |row| row.get(0))
        .unwrap();
    assert_eq!(rows, 1);
}

#[test]
fn the_usage_outbox_records_drains_and_marks_synced_exactly_once() {
    // T5.E: the local outbox half. Record while offline, list what is
    // pending, mark synced after the server accepts, and never resurface it.
    let store = store_with_conversation();
    let record = |id: &str, request: &str, synced: Option<i64>| {
        store
            .record_usage_event(NewUsageEvent {
                id,
                request_id: request,
                user_id: "user-1",
                organization_id: None,
                thread_id: None,
                realtime_session_id: None,
                capability: "realtime",
                path: "direct",
                provider: "openai",
                model_requested: "gpt-realtime",
                model_resolved: "gpt-realtime",
                status: "ok",
                cost_source: "",
                cost_accuracy: "unknown",
                cost_status: "unavailable",
                input_tokens: 10,
                output_tokens: 20,
                cached_read_tokens: 0,
                audio_input_tokens: 5,
                audio_output_tokens: 8,
                total_tokens: 30,
                audio_input_ms: 1000,
                audio_output_ms: 2000,
                total_cost_usd: "0.01337000",
                now: 1,
                synced_at: synced,
            })
            .unwrap();
    };

    record("u1", "request-1", None);
    record("u2", "request-2", Some(50)); // already synced at record time
                                         // Re-record request-1 (e.g. a retry path): must not duplicate.
    record("u1-dup", "request-1", None);

    let (owner, pending) = store.next_unsynced_usage_batch(100).unwrap().unwrap();
    assert_eq!(owner, None, "legacy rows carry no organization owner");
    assert_eq!(
        pending.len(),
        1,
        "only the unsynced, non-duplicate row is pending"
    );
    assert_eq!(pending[0].request_id, "request-1");

    store.mark_usage_synced("request-1", 99).unwrap();
    assert!(
        store.next_unsynced_usage_batch(100).unwrap().is_none(),
        "a reconciled row must not resurface"
    );
}

/// Record one outbox event owned by `organization`.
fn record_owned_usage(
    store: &Store,
    request_id: &str,
    organization: Option<&str>,
    created_at: i64,
) {
    store
        .record_usage_event(NewUsageEvent {
            id: request_id,
            request_id,
            user_id: "user-1",
            organization_id: organization,
            thread_id: None,
            realtime_session_id: None,
            capability: "realtime",
            path: "direct",
            provider: "openai",
            model_requested: "gpt-realtime",
            model_resolved: "gpt-realtime",
            status: "ok",
            cost_source: "",
            cost_accuracy: "unknown",
            cost_status: "unavailable",
            input_tokens: 1,
            output_tokens: 1,
            cached_read_tokens: 0,
            audio_input_tokens: 0,
            audio_output_tokens: 0,
            total_tokens: 2,
            audio_input_ms: 0,
            audio_output_ms: 0,
            total_cost_usd: "0.00100000",
            now: created_at,
            synced_at: None,
        })
        .unwrap();
}

#[test]
fn the_usage_drain_groups_by_the_organization_that_owned_the_work() {
    // Switching Workspaces must never re-attribute usage that already
    // happened, so a batch may only ever contain one organization's events.
    let store = store_with_conversation();
    record_owned_usage(&store, "request-acme-1", Some("org_acme"), 1);
    record_owned_usage(&store, "request-side-1", Some("org_side"), 2);
    record_owned_usage(&store, "request-acme-2", Some("org_acme"), 3);

    let (owner, batch) = store.next_unsynced_usage_batch(100).unwrap().unwrap();
    assert_eq!(owner.as_deref(), Some("org_acme"));
    let ids: Vec<&str> = batch.iter().map(|e| e.request_id.as_str()).collect();
    assert_eq!(ids, vec!["request-acme-1", "request-acme-2"]);

    for id in ids {
        store.mark_usage_synced(id, 10).unwrap();
    }
    let (owner, batch) = store.next_unsynced_usage_batch(100).unwrap().unwrap();
    assert_eq!(owner.as_deref(), Some("org_side"));
    assert_eq!(batch.len(), 1);
}

#[test]
fn a_retired_usage_event_cannot_wedge_the_drain_behind_it() {
    // A person removed from a Workspace before their usage synchronized
    // leaves an event the server will never accept. It must be retired with
    // a safe reason so later events still drain.
    let store = store_with_conversation();
    record_owned_usage(&store, "request-rejected", Some("org_gone"), 1);
    record_owned_usage(&store, "request-current", Some("org_acme"), 2);

    store
        .mark_usage_unsendable(
            &["request-rejected".to_string()],
            "organization_forbidden",
            5,
        )
        .unwrap();

    let (owner, batch) = store.next_unsynced_usage_batch(100).unwrap().unwrap();
    assert_eq!(owner.as_deref(), Some("org_acme"));
    assert_eq!(batch.len(), 1);
    assert_eq!(batch[0].request_id, "request-current");

    let connection = store.connection.lock().unwrap();
    let reason: String = connection
        .query_row(
            "SELECT unsendable_reason FROM usage_events WHERE request_id='request-rejected'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(reason, "organization_forbidden");
}

#[test]
fn recorded_usage_ownership_is_never_rewritten_by_a_later_record() {
    // The outbox is the durable record of who owned the work. A retry that
    // arrives after a Workspace switch must not overwrite that ownership.
    let store = store_with_conversation();
    record_owned_usage(&store, "request-1", Some("org_acme"), 1);
    record_owned_usage(&store, "request-1", Some("org_side"), 2);

    let connection = store.connection.lock().unwrap();
    let owner: String = connection
        .query_row(
            "SELECT organization_id FROM usage_events WHERE request_id='request-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(owner, "org_acme");
}

#[test]
fn money_is_stored_as_an_exact_decimal_string_not_a_float() {
    // Server side is numeric(18,8). A float round-trip would silently lose
    // cents across an hours-long realtime session.
    let store = store_with_conversation();
    let connection = store.connection.lock().unwrap();
    connection
        .execute_batch(
            "INSERT INTO usage_events(id,request_id,user_id,capability,path,provider,status,\
               total_cost_usd,created_at,updated_at) \
               VALUES('usage-1','request-1','user-1','realtime','direct','openai','ok',\
               '0.10000000000000000555',1,1);",
        )
        .unwrap();
    let cost: String = connection
        .query_row(
            "SELECT total_cost_usd FROM usage_events WHERE id='usage-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(cost, "0.10000000000000000555");
}

#[test]
fn unsynced_usage_events_are_cheap_to_find_for_the_drain() {
    let store = store_with_conversation();
    let connection = store.connection.lock().unwrap();
    connection
        .execute_batch(
            "INSERT INTO usage_events(id,request_id,user_id,capability,path,provider,status,created_at,updated_at,synced_at) \
               VALUES('usage-1','request-1','user-1','realtime','direct','openai','ok',1,1,10); \
             INSERT INTO usage_events(id,request_id,user_id,capability,path,provider,status,created_at,updated_at) \
               VALUES('usage-2','request-2','user-1','realtime','direct','openai','ok',2,2);",
        )
        .unwrap();
    let pending: Vec<String> = connection
        .prepare("SELECT request_id FROM usage_events WHERE synced_at IS NULL ORDER BY created_at")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(pending, vec!["request-2".to_string()]);

    let plan: String = connection
        .query_row(
            "EXPLAIN QUERY PLAN SELECT request_id FROM usage_events WHERE synced_at IS NULL",
            [],
            |row| row.get(3),
        )
        .unwrap();
    assert!(
        plan.contains("usage_events_sync_idx"),
        "outbox drain must use the sync index, got: {plan}"
    );
}

#[test]
fn historical_stt_and_tts_usage_rows_remain_storable_for_billing_history() {
    // Category E of the removal inventory: the capabilities are retired for
    // new writes at the application layer, but rows already billed must stay
    // queryable forever, so the constraint keeps accepting them.
    let store = store_with_conversation();
    let connection = store.connection.lock().unwrap();
    for (id, request, capability) in [
        ("usage-1", "request-1", "stt"),
        ("usage-2", "request-2", "tts"),
        ("usage-3", "request-3", "completion"),
        ("usage-4", "request-4", "realtime"),
    ] {
        connection
            .execute(
                "INSERT INTO usage_events(id,request_id,user_id,capability,path,provider,status,created_at,updated_at) \
                   VALUES(?1,?2,'user-1',?3,'direct','openai','ok',1,1)",
                params![id, request, capability],
            )
            .unwrap();
    }
    let stored: i64 = connection
        .query_row("SELECT COUNT(*) FROM usage_events", [], |row| row.get(0))
        .unwrap();
    assert_eq!(stored, 4);
}

/// RCA 2026-07-31 regression.
///
/// Voice Input Host opened a realtime session against its synthetic boot session
/// id, which is not a workspace conversation. The write correctly failed, but
/// the message was a bare `FOREIGN KEY constraint failed` that named neither
/// the table nor the missing row, and it repeated once per streamed event.
/// The error must name the actual cause.
#[test]
fn a_realtime_session_for_an_unknown_conversation_names_the_missing_conversation() {
    let store = store_with_conversation();

    let error = store
        .insert_realtime_session(NewRealtimeSession {
            id: "realtime-1",
            // A bare UUID, exactly the shape the Voice Input Host boot session used.
            conversation_id: "55d7ba26-ffad-4992-9db8-654738466a75",
            user_id: "user-1",
            provider: "openai",
            model: "gpt-realtime",
            voice: "ash",
            predecessor_id: None,
            surface: "console",
            started_at: 1,
        })
        .expect_err("a realtime session must not attach to a missing conversation");

    assert_eq!(
        error, "unknown conversation '55d7ba26-ffad-4992-9db8-654738466a75'",
        "the log must name the missing row, not just the broken rule"
    );
    assert!(
        !error.contains("FOREIGN KEY"),
        "a raw constraint message is what made this cost hours to diagnose"
    );
}

/// A genuine workspace conversation still persists, so the diagnostic change
/// did not turn a working write into a rejection.
#[test]
fn a_realtime_session_for_a_real_conversation_still_persists() {
    let store = store_with_conversation();

    store
        .insert_realtime_session(NewRealtimeSession {
            id: "realtime-1",
            conversation_id: "conversation-1",
            user_id: "user-1",
            provider: "openai",
            model: "gpt-realtime",
            voice: "ash",
            predecessor_id: None,
            surface: "console",
            started_at: 1,
        })
        .expect("a real conversation must accept a realtime session");

    let stored: i64 = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM realtime_sessions WHERE conversation_id='conversation-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored, 1);
}

#[test]
fn a_realtime_session_records_its_rollover_lineage() {
    // Hours-long conversations roll over to a fresh provider session; without
    // lineage, usage attribution and transcript continuity break at the seam.
    let store = store_with_conversation();
    // Use the real writers (T11 dependency on the T5.A table): the rollover
    // manager opens rt-1, then rolls over to rt-2 linked back to rt-1.
    let base = NewRealtimeSession {
        id: "rt-1",
        conversation_id: "conversation-1",
        user_id: "user-1",
        provider: "openai",
        model: "gpt-realtime",
        voice: "ash",
        predecessor_id: None,
        surface: "console",
        started_at: 1,
    };
    store.insert_realtime_session(base.clone()).unwrap();
    store.insert_realtime_session(base.clone()).unwrap(); // idempotent on id
    store
        .insert_realtime_session(NewRealtimeSession {
            id: "rt-2",
            predecessor_id: Some("rt-1"),
            started_at: 2,
            ..base
        })
        .unwrap();
    store
        .end_realtime_session("rt-1", "context_limit", 2)
        .unwrap();
    store
        .end_realtime_session("rt-1", "transport_lost", 9)
        .unwrap(); // no overwrite

    let connection = store.connection.lock().unwrap();
    let count: i64 = connection
        .query_row("SELECT COUNT(*) FROM realtime_sessions", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 2, "re-open of rt-1 must not duplicate");
    let (ended, reason): (Option<i64>, Option<String>) = connection
        .query_row(
            "SELECT ended_at, end_reason FROM realtime_sessions WHERE id='rt-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(ended, Some(2));
    assert_eq!(
        reason.as_deref(),
        Some("context_limit"),
        "first close reason wins"
    );
    let predecessor: Option<String> = connection
        .query_row(
            "SELECT predecessor_id FROM realtime_sessions WHERE id='rt-2'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(predecessor.as_deref(), Some("rt-1"));

    let foreign_key_errors: i64 = connection
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(foreign_key_errors, 0);
}

#[test]
fn model_selection_is_data_driven_by_purpose_and_tier() {
    // T6.D: adding or changing a model is a row, not a release. Built-in
    // defaults exist from the first boot, keyed by purpose and tier only.
    let store = Store::open_in_memory().unwrap();
    store.upsert_user(&user()).unwrap();

    let voice = store
        .default_model_profile("user-1", "voice")
        .unwrap()
        .expect("a built-in voice default must exist");
    assert_eq!(voice.provider, "openai");
    assert_eq!(voice.tier, "fast");
    assert!(
        voice.params_json.contains("ash"),
        "voice params carry the voice name"
    );

    let agent = store
        .default_model_profile("user-1", "agent")
        .unwrap()
        .expect("a built-in agent default must exist");
    assert_eq!(
        agent.tier, "balanced",
        "the agent default is the balanced tier"
    );

    // A model change is a row: changing the id requires no code change.
    let connection = store.connection.lock().unwrap();
    connection
        .execute(
            "UPDATE model_profiles SET model_id='claude-sonnet-5' \
             WHERE id='builtin:agent:balanced'",
            [],
        )
        .unwrap();
    let changed: String = connection
        .query_row(
            "SELECT model_id FROM model_profiles WHERE id='builtin:agent:balanced'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(changed, "claude-sonnet-5");

    // The schema uses purpose and tier, never a third meaning of `role`.
    let columns: Vec<String> = connection
        .prepare("SELECT name FROM pragma_table_info('model_profiles')")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert!(columns.iter().any(|c| c == "purpose"));
    assert!(columns.iter().any(|c| c == "tier"));
    assert!(
        !columns.iter().any(|c| c == "role"),
        "the word role is not reused"
    );
}

#[test]
fn scopes_workspace_rows_by_user() {
    let store = Store::open_in_memory().unwrap();
    let mut second = user();
    second.id = "user-2".into();
    second.email = "other@example.com".into();
    store.upsert_user(&user()).unwrap();
    store.upsert_user(&second).unwrap();
    assert!(store
        .load_workspace("user-2")
        .unwrap()
        .repositories
        .is_empty());
}

#[test]
fn bind_plan_worktree_replaces_existing_thread_binding() {
    let store = store_with_conversation();
    // First binding succeeds.
    let first = store
        .bind_plan_worktree("user-1", "plan-1", "thread-1", "/tmp/thread-1")
        .expect("first binding succeeds");
    assert_eq!(first.plan_id, "plan-1");
    assert_eq!(first.thread_id, "thread-1");

    // A second plan for the same thread evicts the first binding on the
    // UNIQUE(user_id, thread_id) constraint instead of failing.
    let second = store
        .bind_plan_worktree("user-1", "plan-2", "thread-1", "/tmp/thread-1")
        .expect("second binding rebinds thread-1 to plan-2");
    assert_eq!(second.plan_id, "plan-2");
    assert_eq!(second.thread_id, "thread-1");

    let bindings = store
        .list_plan_worktree_bindings("user-1")
        .expect("list bindings");
    assert_eq!(bindings.len(), 1);
    assert_eq!(bindings[0].plan_id, "plan-2");
    assert_eq!(bindings[0].thread_id, "thread-1");
}

#[test]
fn bind_plan_worktree_evicts_prior_binding_that_collides_on_worktree_path() {
    let store = store_with_conversation();
    // A second active repository thread pointed at the same checkout path.
    // This exercises the UNIQUE(user_id, worktree_path) eviction arm, which
    // is distinct from the thread_id arm above.
    {
        let connection = store.connection.lock().expect("store connection");
        connection
            .execute(
                "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) \
                 VALUES('thread-2','repository-1','user-1','Thread Two',1,1,1,'thread-2','/tmp/thread-1','repository')",
                [],
            )
            .expect("second thread");
    }

    store
        .bind_plan_worktree("user-1", "plan-1", "thread-1", "/tmp/thread-1")
        .expect("first binding succeeds");
    let rebound = store
        .bind_plan_worktree("user-1", "plan-2", "thread-2", "/tmp/thread-1")
        .expect("second binding evicts the worktree-path collision");
    assert_eq!(rebound.plan_id, "plan-2");
    assert_eq!(rebound.thread_id, "thread-2");

    let bindings = store
        .list_plan_worktree_bindings("user-1")
        .expect("list bindings");
    assert_eq!(bindings.len(), 1);
    assert_eq!(bindings[0].plan_id, "plan-2");
    assert_eq!(bindings[0].worktree_path, "/tmp/thread-1");
}

#[test]
fn bind_plan_worktree_rejects_a_path_that_is_not_the_thread_checkout() {
    let store = store_with_conversation();
    let error = store
        .bind_plan_worktree("user-1", "plan-1", "thread-1", "/tmp/somewhere-else")
        .expect_err("a path that is not the thread checkout is rejected");
    assert_eq!(error, "unknown active repository thread");
    assert!(store
        .list_plan_worktree_bindings("user-1")
        .expect("list bindings")
        .is_empty());
}

#[cfg(unix)]
#[test]
fn bind_plan_worktree_matches_a_symlinked_checkout_path() {
    use std::os::unix::fs::symlink;

    // A real checkout reached through a symlinked prefix: the thread stores
    // the resolved path while the caller passes the symlinked alias (the
    // macOS `/tmp -> /private/tmp` case). Binding must still succeed.
    let root = std::env::temp_dir().join(format!("exec-bind-{}", uuid::Uuid::new_v4()));
    let real = root.join("real");
    let link = root.join("link");
    std::fs::create_dir_all(&real).expect("create real checkout");
    symlink(&real, &link).expect("create symlink alias");
    let resolved = std::fs::canonicalize(&real)
        .expect("canonicalize real checkout")
        .to_string_lossy()
        .into_owned();

    let store = Store::open_in_memory().unwrap();
    store.upsert_user(&user()).unwrap();
    {
        let connection = store.connection.lock().unwrap();
        connection
            .execute_batch(&format!(
                "INSERT INTO repositories(id,user_id,name,origin,created_at,updated_at,path,base_branch) \
                   VALUES('repository-1','user-1','exec','local',1,1,'/tmp/exec','main'); \
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) \
                   VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'thread-1','{}','repository');",
                resolved
            ))
            .unwrap();
    }

    let binding = store
        .bind_plan_worktree("user-1", "plan-1", "thread-1", &link.to_string_lossy())
        .expect("symlinked alias resolves to the stored checkout");
    // The caller's path is persisted verbatim; matching is only for
    // validation, not rewriting.
    assert_eq!(binding.worktree_path, link.to_string_lossy());

    std::fs::remove_dir_all(&root).ok();
}
