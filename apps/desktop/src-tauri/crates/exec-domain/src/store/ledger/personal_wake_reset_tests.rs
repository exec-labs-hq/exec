use super::*;
use crate::store::orchestration::ControlRunRequest;

fn fixture() -> (Store, String) {
    let store = crate::store::tests::store_with_conversation();
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO threads(id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
           VALUES('personal-thread','user-1','Personal',1,1,1,'','/tmp/personal','task');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at,purpose)
           VALUES('personal','personal-thread','user-1','Personal','codex',1,1,'personal');",
    ).unwrap();
    let root = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "personal-thread",
            conversation_id: "personal",
            objective: "Personal work",
            now_ms: 1,
        })
        .unwrap();
    pause(&store, &root.run_id);
    (store, root.run_id)
}

fn pause(store: &Store, run_id: &str) {
    store.anchor_parent_wake(run_id, 1000).unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_parent_wakes SET wakes_in_window=15,paused_at_ms=2000,
           last_skip_reason='awaiting_human',updated_at_ms=2000 WHERE run_id=?1",
            [run_id],
        )
        .unwrap();
}

fn wake(store: &Store, run_id: &str) -> (i64, Option<i64>, Option<String>, i64) {
    store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT wakes_in_window,paused_at_ms,last_skip_reason,updated_at_ms
         FROM orchestration_parent_wakes WHERE run_id=?1",
            [run_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap()
}

fn message<'a>(id: &'a str, conversation_id: &'a str) -> BeginUserTurn<'a> {
    BeginUserTurn {
        item: AppendItem {
            id,
            conversation_id,
            user_id: "user-1",
            source: ItemSource::User,
            kind: ItemKind::UserMessage,
            native_event_id: Some(id),
            turn_id: None,
            parent_item_id: None,
            content_origin: ContentOrigin::HumanProvided,
            rights_basis: "user_authored",
            text_content: Some("Please continue"),
            payload_json: None,
            now: 100,
        },
        turn: NewTurn {
            id,
            conversation_id,
            user_item_id: id,
            native_turn_id: Some(id),
            harness_id: "codex",
            model_id: None,
            adapter_version: None,
            now: 100,
        },
    }
}

#[test]
fn new_owned_human_turn_resets_only_its_personal_root_wake_budget() {
    let (store, run_id) = fixture();
    store.begin_user_turn(message("human", "personal")).unwrap();
    assert_eq!(wake(&store, &run_id), (0, None, None, 100_000));
    let runs: i64 = store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM runs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(runs, 1, "a human message never rotates its Run");
}

#[test]
fn replaying_an_existing_human_item_does_not_grant_another_wake_batch() {
    let (store, run_id) = fixture();
    store.begin_user_turn(message("human", "personal")).unwrap();
    pause(&store, &run_id);
    let before = wake(&store, &run_id);
    assert_eq!(
        store.begin_user_turn(message("human", "personal")).unwrap(),
        1
    );
    assert_eq!(wake(&store, &run_id), before);
}

#[test]
fn injected_or_non_human_boundaries_never_reset_the_budget() {
    for (source, kind, origin) in [
        (
            ItemSource::User,
            ItemKind::UserMessage,
            ContentOrigin::SystemGenerated,
        ),
        (
            ItemSource::Host,
            ItemKind::UserMessage,
            ContentOrigin::HumanProvided,
        ),
        (
            ItemSource::Harness,
            ItemKind::AssistantMessage,
            ContentOrigin::HumanProvided,
        ),
    ] {
        let (store, run_id) = fixture();
        let before = wake(&store, &run_id);
        let mut input = message("injected", "personal");
        input.item.source = source;
        input.item.kind = kind;
        input.item.content_origin = origin;
        store.begin_user_turn(input).unwrap();
        assert_eq!(wake(&store, &run_id), before);
    }
}

#[test]
fn legacy_task_project_and_loop_turns_keep_their_existing_wake_policy() {
    for scope in ["legacy", "project", "loop"] {
        let (store, run_id) = fixture();
        let sql = match scope {
            "legacy" => "UPDATE conversations SET purpose=NULL WHERE id='personal';",
            "project" => "UPDATE threads SET kind='repository',repository_id='repository-1',branch='main' WHERE id='personal-thread';",
            _ => "INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
                    VALUES('loop','user-1','','repository-1','loop','Loop','Keep working',1,1);
                  UPDATE threads SET kind='repository',repository_id='repository-1',branch='main',loop_id='loop' WHERE id='personal-thread';
                  UPDATE runs SET repository_id='repository-1',loop_id='loop',loop_version=1,trigger='manual';",
        };
        store.lock_connection().unwrap().execute_batch(sql).unwrap();
        let before = wake(&store, &run_id);
        store.begin_user_turn(message("human", "personal")).unwrap();
        assert_eq!(wake(&store, &run_id), before, "{scope}");
    }
}

#[test]
fn a_child_conversation_human_item_cannot_reset_its_parent() {
    let (store, run_id) = fixture();
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at,purpose)
           VALUES('child','personal-thread','user-1','Child','codex',1,1,'personal');",
    ).unwrap();
    store.lock_connection().unwrap().execute(
        "INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,
           title,task,state,current_generation,created_at_ms,updated_at_ms,parent_worker_id)
         SELECT 'child-worker',run_id,'investigator','Investigator',0,'read_only',
           'Check','Check sources','active',1,1,1,id FROM orchestration_workers
         WHERE run_id=?1 AND parent_worker_id IS NULL", [&run_id],
    ).unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,
           interface_mode,harness_id,child_conversation_id,state,may_have_mutated)
         VALUES('child-worker',1,0,'managed','codex','child','running',0);",
        )
        .unwrap();
    let before = wake(&store, &run_id);
    store
        .begin_user_turn(message("child-human", "child"))
        .unwrap();
    assert_eq!(wake(&store, &run_id), before);
}

#[test]
fn wrong_owner_or_failed_turn_acceptance_cannot_reset_wakes() {
    let (store, run_id) = fixture();
    let before = wake(&store, &run_id);
    let mut wrong_owner = message("foreign", "personal");
    wrong_owner.item.user_id = "other";
    assert!(matches!(
        store.begin_user_turn(wrong_owner),
        Err(LedgerError::NotOwned)
    ));
    let attachment = NewUserAttachment {
        id: "bad",
        link_id: "bad-link",
        sha256: "invalid",
        byte_count: 1,
        media_type: "text/plain",
        storage_path: "/tmp/invalid",
    };
    assert!(store
        .begin_user_turn_with_attachments(message("failed", "personal"), &[attachment])
        .is_err());
    assert_eq!(wake(&store, &run_id), before);
}

#[test]
fn wake_reset_failure_rolls_back_the_human_item_and_turn_together() {
    let (store, run_id) = fixture();
    let before = wake(&store, &run_id);
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_wake_reset BEFORE UPDATE ON orchestration_parent_wakes
         BEGIN SELECT RAISE(ABORT,'controlled wake reset failure'); END;",
        )
        .unwrap();
    assert!(store
        .begin_user_turn(message("atomic", "personal"))
        .is_err());
    assert_eq!(wake(&store, &run_id), before);
    let counts: (i64, i64) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT (SELECT COUNT(*) FROM conversation_items WHERE id='atomic'),
                (SELECT COUNT(*) FROM conversation_turns WHERE id='atomic')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(counts, (0, 0));
}

#[test]
fn request_aware_human_admission_resets_once_and_replay_preserves_the_next_pause() {
    let (store, run_id) = fixture();
    let request = "ad735498-c874-45fe-bb85-8887866342e7";
    let hash = "0".repeat(64);
    assert_eq!(
        store
            .begin_requested_user_turn(message(request, "personal"), &[], request, &hash)
            .unwrap(),
        RequestedSendState::New
    );
    assert_eq!(wake(&store, &run_id), (0, None, None, 100_000));
    pause(&store, &run_id);
    let before = wake(&store, &run_id);
    assert_eq!(
        store
            .begin_requested_user_turn(message(request, "personal"), &[], request, &hash)
            .unwrap(),
        RequestedSendState::Unconfirmed
    );
    assert_eq!(wake(&store, &run_id), before);
}
