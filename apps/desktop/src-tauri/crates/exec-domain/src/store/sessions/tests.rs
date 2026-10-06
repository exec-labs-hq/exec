use super::*;
use crate::sessions::spec::{AgentStartSpec, FrozenSpec, Workspace};
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

pub(super) fn store() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1),('user-2','b@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);",
        )
        .unwrap();
    store
}

pub(super) fn spec(prompt: &str) -> FrozenSpec {
    AgentStartSpec {
        repository_id: "repo-1".into(),
        workspace: Workspace::New {
            title: "Nightly - Oct 5, 07:00".into(),
        },
        harness_id: "codex".into(),
        model_id: None,
        effort: None,
        prompt: prompt.into(),
        planning_request: None,
        requires: vec!["exec_mcp".into()],
        tags: vec!["loop:l1".into()],
    }
    .freeze()
    .unwrap()
}

pub(super) fn accept(store: &Store, key: &str, prompt: &str) -> AcceptOutcome {
    accept_for(store, "user-1", key, prompt)
}

pub(super) fn accept_for(store: &Store, user: &str, key: &str, prompt: &str) -> AcceptOutcome {
    let frozen = spec(prompt);
    store
        .accept_start(&NewStart {
            idempotency_key: key,
            user_id: user,
            spec_json: &frozen.json,
            spec_sha256: &frozen.sha256,
            deadline_at_ms: NOW + 3_600_000,
            now_ms: NOW,
        })
        .unwrap()
}

#[test]
fn a_new_key_creates_one_accepted_request_with_derived_ids() {
    let store = store();
    let AcceptOutcome::Created(request) = accept(&store, "loop-run:r1:1", "go") else {
        panic!("a new key is created");
    };
    assert_eq!(request.state, StartState::Accepted);
    assert_eq!(
        request.thread_id,
        crate::sessions::spec::thread_id_for_key("loop-run:r1:1")
    );
    assert_eq!(
        request.conversation_id,
        crate::sessions::spec::conversation_id_for_key("loop-run:r1:1")
    );
    assert_eq!(
        (
            request.lease_epoch,
            request.stop_requested_at_ms,
            request.closed_at_ms
        ),
        (0, None, None)
    );
    assert_eq!(request.tags, r#"["loop:l1"]"#);
}

#[test]
fn the_same_key_and_bytes_replay_and_different_bytes_conflict_without_a_change() {
    let store = store();
    accept(&store, "k", "go");
    assert!(
        matches!(accept(&store, "k", "go"), AcceptOutcome::Replay(request) if request.state == StartState::Accepted)
    );
    assert_eq!(
        accept(&store, "k", "go differently"),
        AcceptOutcome::Conflict
    );
    let kept = store.start_request("k").unwrap().unwrap();
    assert_eq!(
        kept.spec_sha256,
        spec("go").sha256,
        "the existing request keeps running unchanged"
    );
    assert_eq!(
        accept_for(&store, "user-2", "k", "go"),
        AcceptOutcome::Conflict,
        "a key belongs to one person"
    );
}

#[test]
fn a_fourth_open_start_is_busy_and_writes_nothing() {
    let store = store();
    for key in ["a", "b", "c"] {
        assert!(matches!(
            accept(&store, key, "go"),
            AcceptOutcome::Created(_)
        ));
    }
    assert_eq!(accept(&store, "d", "go"), AcceptOutcome::Busy);
    assert!(store.start_request("d").unwrap().is_none());
    // A finished start frees a seat.
    let (request, epoch) = store.claim_next_start(NOW).unwrap().unwrap();
    store
        .fail_start(
            &request.idempotency_key,
            epoch,
            "agent_unavailable",
            None,
            NOW + 1,
        )
        .unwrap();
    assert!(matches!(
        accept(&store, "d", "go"),
        AcceptOutcome::Created(_)
    ));
}

#[test]
fn an_unknown_repository_is_refused() {
    let store = store();
    let frozen = spec("go");
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE repositories SET deleted_at=5", [])
        .unwrap();
    let result = store.accept_start(&NewStart {
        idempotency_key: "k",
        user_id: "user-1",
        spec_json: &frozen.json,
        spec_sha256: &frozen.sha256,
        deadline_at_ms: NOW + 10,
        now_ms: NOW,
    });
    assert_eq!(result.unwrap_err(), "Repository is unavailable.");
}

#[test]
fn a_claim_bumps_the_epoch_and_no_second_worker_can_claim_while_the_lease_holds() {
    let store = store();
    accept(&store, "k", "go");
    let (request, epoch) = store.claim_next_start(NOW).unwrap().unwrap();
    assert_eq!((request.idempotency_key.as_str(), epoch), ("k", 1));
    assert!(store.claim_next_start(NOW + 1).unwrap().is_none());
    let (_, later) = store
        .claim_next_start(NOW + START_LEASE_MS + 1)
        .unwrap()
        .unwrap();
    assert_eq!(
        later, 2,
        "an expired lease is claimable again, under a new epoch"
    );
}

#[test]
fn only_the_current_epoch_moves_the_row() {
    let store = store();
    accept(&store, "k", "go");
    let (_, first) = store.claim_next_start(NOW).unwrap().unwrap();
    let (_, second) = store
        .claim_next_start(NOW + START_LEASE_MS + 1)
        .unwrap()
        .unwrap();
    let patch = StartPatch {
        worktree_path: Some("/tmp/wt"),
        branch_name: Some("lbranch"),
        base_sha: Some("abc"),
    };
    assert!(
        !store
            .advance_start("k", first, StartState::WorkspaceReserved, &patch, NOW + 5)
            .unwrap(),
        "a lost lease"
    );
    assert!(store
        .advance_start("k", second, StartState::WorkspaceReserved, &patch, NOW + 5)
        .unwrap());
    let moved = store.start_request("k").unwrap().unwrap();
    assert_eq!(moved.state, StartState::WorkspaceReserved);
    assert_eq!(
        (
            moved.worktree_path.as_deref(),
            moved.branch_name.as_deref(),
            moved.base_sha.as_deref()
        ),
        (Some("/tmp/wt"), Some("lbranch"), Some("abc"))
    );
    assert!(store
        .advance_start(
            "k",
            second,
            StartState::WorkspaceReady,
            &StartPatch::default(),
            NOW + 6
        )
        .unwrap());
    let kept = store.start_request("k").unwrap().unwrap();
    assert_eq!(
        kept.worktree_path.as_deref(),
        Some("/tmp/wt"),
        "a transition without a patch keeps what was recorded"
    );
}

#[test]
fn a_terminal_start_never_moves_again() {
    let store = store();
    accept(&store, "k", "go");
    let (_, epoch) = store.claim_next_start(NOW).unwrap().unwrap();
    assert!(store
        .advance_start(
            "k",
            epoch,
            StartState::Prompted,
            &StartPatch::default(),
            NOW + 1
        )
        .unwrap());
    assert!(!store
        .advance_start(
            "k",
            epoch,
            StartState::PromptSending,
            &StartPatch::default(),
            NOW + 2
        )
        .unwrap());
    assert!(!store.fail_start("k", epoch, "late", None, NOW + 3).unwrap());
    assert!(!store.renew_start_lease("k", epoch, NOW + 3).unwrap());
    assert!(store
        .claim_next_start(NOW + START_LEASE_MS * 10)
        .unwrap()
        .is_none());
}

#[test]
fn a_failure_records_its_reason_and_frees_the_lease() {
    let store = store();
    accept(&store, "k", "go");
    let (_, epoch) = store.claim_next_start(NOW).unwrap().unwrap();
    assert!(store
        .fail_start(
            "k",
            epoch,
            "network_unavailable",
            Some("dns failed"),
            NOW + 1
        )
        .unwrap());
    let failed = store.start_request("k").unwrap().unwrap();
    assert_eq!(
        (
            failed.state,
            failed.reason_code.as_deref(),
            failed.lease_expires_at_ms
        ),
        (StartState::Failed, Some("network_unavailable"), None)
    );
}

#[test]
fn an_overdue_open_start_is_listed_and_a_finished_one_is_not() {
    let store = store();
    accept(&store, "b-open", "go");
    accept(&store, "a-done", "again");
    let (claimed, epoch) = store.claim_next_start(NOW).unwrap().unwrap();
    assert_eq!(claimed.idempotency_key, "a-done");
    store
        .advance_start(
            "a-done",
            epoch,
            StartState::Prompted,
            &StartPatch::default(),
            NOW,
        )
        .unwrap();
    let overdue = store.overdue_starts(NOW + 3_600_001, 10).unwrap();
    assert_eq!(overdue, vec!["b-open".to_string()]);
    assert!(store.overdue_starts(NOW, 10).unwrap().is_empty());
}
