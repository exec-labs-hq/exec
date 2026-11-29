//! Reattachment rotates only the eligible worker secret, inside its authorized answer window.
use super::*;
use crate::orchestration::delegate_item::DelegateItem;
use crate::orchestration::message::MessageKind;
use crate::orchestration::service::{DelegateRequest, OrchestrationService};
use crate::orchestration::service_fixture::ports;
use crate::orchestration::types::{OrchestrationAccess, SwarmIsolation};
use crate::store::orchestration::message_fixture::{swarm, NOW};
use crate::store::orchestration::send_fixture::outgoing;
use crate::store::orchestration::{Bind, PersonSend};

struct Fixture {
    store: Arc<Store>,
    worker: String,
    run: String,
    token: String,
    question: String,
}
fn fixture() -> Fixture {
    fixture_role("reviewer")
}
fn fixture_role(role: &str) -> Fixture {
    let harness = if role == "planner" {
        "antigravity_cli"
    } else {
        "codex"
    };
    let s = swarm();
    s.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE threads SET repository_id=NULL,branch='',kind='task';
         UPDATE runs SET repository_id=NULL;
         UPDATE conversations SET purpose='personal' WHERE id='conversation-1';",
        )
        .unwrap();
    let service = OrchestrationService::new(s.store.clone(), ports(&s.store).0);
    let item = DelegateItem {
        name: Some("worker".into()),
        role: Some(role.into()),
        spec: None,
        task: "Inspect".into(),
        title: None,
        agent: Some(harness.into()),
        isolation: SwarmIsolation::Shared,
        base_commit_sha: None,
        depends_on: vec![],
        key: Some("worker".into()),
    };
    let worker = service
        .delegate(
            "conversation-1",
            &DelegateRequest {
                items: vec![item],
                window: None,
            },
            NOW,
        )
        .unwrap()
        .receipts[0]
        .worker_id
        .clone();
    s.store
        .create_conversation_binding(NewConversationBinding {
            id: "worker-chat",
            thread_id: "thread-1",
            user_id: "user-1",
            title: "Worker",
            title_source: "generated",
            harness_id: harness,
            selected_model_id: None,
            adapter_version: None,
            transcript_protocol: "v2",
            now: NOW / 1000,
        })
        .unwrap();
    let Bind::Bound {
        secret: Some(token),
    } = s
        .store
        .orchestration_bind(
            &worker,
            1,
            "worker-chat",
            None,
            Some(NOW + 12 * 3_600_000),
            NOW,
        )
        .unwrap()
    else {
        panic!("bound capability");
    };
    let question = s
        .store
        .orchestration_send(
            "worker-chat",
            &outgoing("parent", MessageKind::Question, "question"),
            None,
            NOW + 1,
        )
        .unwrap()
        .delivered[0]
        .message
        .message_id
        .clone();
    Fixture {
        store: s.store,
        worker,
        run: s.run_id,
        token,
        question,
    }
}
fn answer(f: &Fixture, now: i64) {
    f.store
        .orchestration_person_send(
            "user-1",
            &PersonSend {
                run_id: f.run.clone(),
                to: "/root/worker".into(),
                kind: MessageKind::Answer,
                text: "Continue".into(),
                re: Some(f.question.clone()),
                interrupt: false,
                key: "answer".into(),
            },
            now,
        )
        .unwrap();
}
fn resume(f: &Fixture, now: i64) -> Option<String> {
    issue_resume_capability(&f.store, "user-1", "thread-1", "worker-chat", now).unwrap()
}

#[test]
fn detached_personal_worker_gets_fresh_member_secret_without_extending_answer_deadline() {
    let f = fixture();
    let later = NOW + 25 * 3_600_000;
    assert!(f
        .store
        .verify_conversation_capability(&f.token, later)
        .unwrap()
        .is_none());
    assert!(
        resume(&f, later).is_none(),
        "expiry alone grants no fresh authority"
    );
    answer(&f, later);
    let expiry = later + 12 * 3_600_000;
    let fresh = resume(&f, later + 10).expect("fresh scoped worker secret after the native answer");
    assert_ne!(fresh, f.token);
    assert!(f
        .store
        .verify_conversation_capability(&f.token, later + 11)
        .unwrap()
        .is_none());
    let scope = f
        .store
        .verify_conversation_capability(&fresh, later + 11)
        .unwrap()
        .unwrap();
    assert_eq!(scope.orchestration, OrchestrationAccess::Member);
    assert_eq!(scope.run_id.as_deref(), Some(f.run.as_str()));
    assert_eq!(scope.conversation_id, "worker-chat");
    assert!(f.store.conversation_capability_valid(&scope, later + 11));
    assert!(f
        .store
        .verify_conversation_capability(&fresh, expiry)
        .unwrap()
        .is_none());
}

#[test]
fn detached_personal_worker_never_reissues_revoked_old_generation_or_closed_authority() {
    for guard in [
        "revoked",
        "old-generation",
        "stopped",
        "archived",
        "foreign",
        "readback",
    ] {
        let f = fixture();
        let later = NOW + 25 * 3_600_000;
        answer(&f, later);
        let db = f.store.lock_connection().unwrap();
        match guard {
            "revoked" => {
                db.execute(
                    "UPDATE mcp_conversation_capabilities SET revoked_at_ms=?1",
                    [later],
                )
                .unwrap();
            }
            "old-generation" => {
                db.execute(
                    "UPDATE orchestration_workers SET current_generation=2 WHERE id=?1",
                    [&f.worker],
                )
                .unwrap();
            }
            "stopped" => {
                db.execute(
                    "UPDATE orchestration_workers SET state='stopped' WHERE id=?1",
                    [&f.worker],
                )
                .unwrap();
            }
            "archived" => {
                db.execute(
                    "UPDATE conversations SET archived_at=1 WHERE id='conversation-1'",
                    [],
                )
                .unwrap();
            }
            "readback" => {
                db.execute("UPDATE mcp_conversation_capabilities SET orchestration='readback',readback_until_ms=?1",[later+600_000]).unwrap();
            }
            _ => {}
        }
        let before:String=db.query_row("SELECT token_sha256 FROM mcp_conversation_capabilities WHERE conversation_id='worker-chat'",[],|r|r.get(0)).unwrap();
        drop(db);
        let user = if guard == "foreign" {
            "other"
        } else {
            "user-1"
        };
        assert!(
            issue_resume_capability(&f.store, user, "thread-1", "worker-chat", later + 1)
                .unwrap()
                .is_none(),
            "{guard}"
        );
        let after:String=f.store.lock_connection().unwrap().query_row("SELECT token_sha256 FROM mcp_conversation_capabilities WHERE conversation_id='worker-chat'",[],|r|r.get(0)).unwrap();
        assert_eq!(before, after, "{guard}");
    }
}

#[tokio::test]
async fn attached_personal_worker_keeps_secret_and_read_only_file_policy() {
    let f = fixture();
    let later = NOW + 25 * 3_600_000;
    answer(&f, later);
    let temp = tempfile::tempdir().unwrap();
    let runtime = HarnessHostRuntime::new(
        f.store.clone(),
        temp.path().join("artifacts"),
        None,
        "test".into(),
    );
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge: crate::harness_host::bridge::bridge_with_attached_session("worker-chat"),
    };
    assert!(prepare_resume_capability(
        &runtime,
        "user-1",
        "thread-1",
        "worker-chat",
        "codex",
        false
    )
    .await
    .unwrap()
    .is_none());
    assert!(f
        .store
        .verify_conversation_capability(&f.token, later + 1)
        .unwrap()
        .is_some());
    assert_eq!(
        resolve_conversation_file_policy(f.store, "worker-chat".into())
            .await
            .unwrap(),
        Some(protocol::HarnessFilePolicy::ReadOnly)
    );
}

#[test]
fn personal_lead_reattaches_with_only_its_original_delegate_role_and_existing_root() {
    let f = fixture_role("planner");
    let later = NOW + 25 * 3_600_000;
    answer(&f, later);
    let token = resume(&f, later + 1).unwrap();
    let scope = f
        .store
        .verify_conversation_capability(&token, later + 1)
        .unwrap()
        .unwrap();
    assert_eq!(scope.orchestration, OrchestrationAccess::Delegate);
    assert_eq!(scope.conversation_id, "worker-chat");
    let roots:i64=f.store.lock_connection().unwrap().query_row("SELECT COUNT(*) FROM orchestration_workers WHERE run_id=?1 AND parent_worker_id IS NULL",[&f.run],|r|r.get(0)).unwrap();
    assert_eq!(roots, 1);
}
