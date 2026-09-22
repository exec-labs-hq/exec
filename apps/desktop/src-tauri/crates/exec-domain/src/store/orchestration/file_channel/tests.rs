use super::*;
use crate::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, MutationCapability,
    WorkerLiveness,
};
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn fixture() -> Store {
    let store = Store::open_in_memory().expect("in-memory store");
    store
        .lock_connection()
        .expect("store connection")
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','person@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec-root','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Control',1,1,1,'main','/tmp/exec-root');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('conversation-1','thread-1','user-1','Control','codex','generated',1,1);",
        )
        .expect("fixture rows");
    store
}

fn limits() -> AdmissionLimits {
    AdmissionLimits {
        max_active_workers: 4,
        max_active_mutation_workers: 1,
        delegation_enabled: true,
    }
}

fn child_request<'a>(parent_conversation_id: &'a str) -> AdmitWorker<'a> {
    AdmitWorker {
        user_id: "user-1",
        thread_id: "thread-1",
        parent_conversation_id,
        role_id: "implementation",
        role_name: "Implementation",
        mutation_capability: MutationCapability::ReadOnly,
        planner_capability: false,
        candidate_position: 0,
        interface_mode: InterfaceMode::Managed,
        harness_id: "codex",
        model_id: None,
        model_effort: None,
        title: "Inspect the durable model",
        task: "Inspect the durable model.",
        exec_task_id: None,
        delegation_receipt_id: None,
        limits: limits(),
        now_ms: NOW,
    }
}

fn root_and_child(store: &Store) -> (ControlRun, crate::store::orchestration::Admission) {
    let root = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Coordinate the work.",
            now_ms: NOW,
        })
        .expect("control root");
    let AdmissionOutcome::Admitted(child) = store
        .admit_worker_under_parent(
            &child_request("conversation-1"),
            &root.worker_id,
            WorkerRole::Worker,
        )
        .expect("child admission")
    else {
        panic!("child must be admitted");
    };
    (root, child)
}

#[test]
fn control_root_is_idempotent_and_projected_as_the_only_root() {
    let store = fixture();
    let (root, child) = root_and_child(&store);
    let repeated = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "A later title cannot make another root.",
            now_ms: NOW + 1,
        })
        .expect("same control root");
    assert_eq!(repeated.run_id, root.run_id);
    assert_eq!(repeated.worker_id, root.worker_id);
    assert_eq!(repeated.generation, root.generation);
    assert_eq!(repeated.tracking_key, None);
    assert_eq!(
        store.worker_depth(&root.run_id, &root.worker_id).unwrap(),
        Some(0)
    );
    assert_eq!(
        store.worker_depth(&root.run_id, &child.worker_id).unwrap(),
        Some(1)
    );

    let run = store
        .thread_orchestration("user-1", "thread-1", NOW)
        .expect("orchestration read")
        .expect("active run");
    let projected_root = run
        .workers
        .iter()
        .find(|worker| worker.id == root.worker_id)
        .unwrap();
    let projected_child = run
        .workers
        .iter()
        .find(|worker| worker.id == child.worker_id)
        .unwrap();
    assert_eq!(projected_root.parent_worker_id, None);
    assert_eq!(projected_root.role, WorkerRole::Orchestrator);
    assert_eq!(
        projected_child.parent_worker_id.as_deref(),
        Some(root.worker_id.as_str())
    );
    assert_eq!(projected_child.role, WorkerRole::Worker);
}

#[test]
fn replay_status_and_parent_mailbox_are_scoped_to_the_direct_parent() {
    let store = fixture();
    let (root, child) = root_and_child(&store);
    let first = store
        .record_processed_file_request(
            &root.run_id,
            &child.worker_id,
            "request-1",
            r#"{"ok":true}"#,
            NOW,
        )
        .expect("first receipt");
    let replay = store
        .record_processed_file_request(
            &root.run_id,
            &child.worker_id,
            "request-1",
            r#"{"ok":false}"#,
            NOW + 1,
        )
        .expect("replay receipt");
    assert!(first.inserted, "the first writer reserves the replay key");
    assert!(
        !replay.inserted,
        "a duplicate never reserves the replay key"
    );
    assert_eq!(
        replay.reply_json, first.reply_json,
        "the first effect reply is canonical"
    );

    let pending = r#"{"ok":false,"error":{"code":"unavailable"}}"#;
    let completed = r#"{"ok":true,"result":{"accepted":true}}"#;
    store
        .record_processed_file_request(&root.run_id, &child.worker_id, "request-2", pending, NOW)
        .expect("reserve replay key before dispatch");
    let final_receipt = store
        .complete_processed_file_request(
            &root.run_id,
            &child.worker_id,
            "request-2",
            pending,
            completed,
        )
        .expect("complete reserved receipt");
    assert_eq!(final_receipt.reply_json, completed);
    assert_eq!(
        store
            .record_processed_file_request(
                &root.run_id,
                &child.worker_id,
                "request-2",
                r#"{"ok":false}"#,
                NOW + 1,
            )
            .expect("replay after completion")
            .reply_json,
        completed,
        "a replay observes the completed reply and never takes ownership",
    );

    let same_as_placeholder = r#"{"ok":false,"error":{"code":"unavailable"}}"#;
    store
        .record_processed_file_request(
            &root.run_id,
            &child.worker_id,
            "request-3",
            same_as_placeholder,
            NOW,
        )
        .expect("reserve a request whose final reply matches its placeholder");
    store
        .complete_processed_file_request(
            &root.run_id,
            &child.worker_id,
            "request-3",
            same_as_placeholder,
            same_as_placeholder,
        )
        .expect("complete an unchanged reply");
    assert!(
        !store
            .record_processed_file_request(
                &root.run_id,
                &child.worker_id,
                "request-3",
                same_as_placeholder,
                NOW + 1,
            )
            .expect("replay an unchanged reply")
            .inserted,
        "a matching reply must not make a replay look newly reserved",
    );

    assert!(store
        .mirror_file_worker_status(
            &root.run_id,
            &child.worker_id,
            child.generation,
            WorkerStatusMirror {
                state: WorkerLiveness::NeedsParent,
                headline: "Need a design choice",
                observed_at_ms: NOW + 2,
            },
        )
        .expect("status mirror"));
    store
        .mailbox_append(
            &child.worker_id,
            child.generation,
            "question",
            "Which interface should own this?",
            "question-1",
            NOW + 3,
        )
        .expect("child mail");
    assert_eq!(
        store
            .direct_parent_unacknowledged_mail_count(&root.run_id, &root.worker_id)
            .expect("mail count"),
        1
    );
    let mail = store
        .mailbox_drain_for_direct_parent(&root.run_id, &root.worker_id, 10, NOW + 4)
        .expect("direct parent mail");
    assert_eq!(mail.len(), 1);
    assert_eq!(mail[0].worker_id, child.worker_id);
    assert_eq!(
        store
            .direct_parent_wake_candidates(10)
            .expect("wake candidates"),
        vec![DirectParentWakeCandidate {
            run_id: root.run_id.clone(),
            parent_worker_id: root.worker_id.clone(),
            generation: root.generation,
            user_id: "user-1".to_string(),
            thread_id: "thread-1".to_string(),
            conversation_id: Some("conversation-1".to_string()),
            conversation_state: Some("creating".to_string()),
            pending_mail: 1,
            oldest_mail_at_ms: NOW + 3,
            last_wake_at_ms: None,
            pending_mail_at_last_wake: None,
        }]
    );
    assert!(store
        .record_direct_parent_wake(&root.run_id, &root.worker_id, 1, NOW + 4)
        .expect("wake record"));
    assert_eq!(
        store
            .direct_parent_wake(&root.run_id, &root.worker_id)
            .expect("wake read")
            .expect("wake exists")
            .pending_mail_at_last_wake,
        1
    );

    let run = store
        .thread_orchestration("user-1", "thread-1", NOW + 5)
        .expect("orchestration read")
        .expect("active run");
    let projected_child = run
        .workers
        .iter()
        .find(|worker| worker.id == child.worker_id)
        .unwrap();
    assert_eq!(
        projected_child.status_state,
        Some(WorkerLiveness::NeedsParent)
    );
    assert_eq!(
        projected_child.headline.as_deref(),
        Some("Need a design choice")
    );
}

#[test]
fn settled_control_runs_expose_only_their_durable_worktree_scope() {
    let store = fixture();
    let root = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Coordinate the work.",
            now_ms: NOW,
        })
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET phase='settled',outcome='stopped',ended_at_ms=?2 WHERE id=?1",
            rusqlite::params![root.run_id, NOW + 1],
        )
        .unwrap();

    assert_eq!(
        store.settled_file_channel_runs(10).unwrap(),
        vec![SettledFileChannelRun {
            run_id: root.run_id,
            worktree_path: "/tmp/exec-root".to_string(),
        }]
    );
}

#[test]
fn file_channel_worktrees_keep_only_active_control_run_ids() {
    let store = fixture();
    let root = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Coordinate the work.",
            now_ms: NOW,
        })
        .unwrap();
    assert_eq!(
        store.file_channel_worktrees().unwrap(),
        vec![FileChannelWorktree {
            worktree_path: "/tmp/exec-root".to_string(),
            live_run_ids: std::collections::BTreeSet::from([root.run_id]),
        }]
    );
}
