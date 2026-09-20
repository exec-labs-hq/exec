use std::path::Path;

use super::*;
use exec_domain::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, MutationCapability,
};
use exec_domain::store::Store;

fn principal() -> VerifiedPrincipal {
    VerifiedPrincipal {
        user_id: "user-1".to_owned(),
        organization_id: Some("org-1".to_owned()),
        organization_role: Some("member".to_owned()),
    }
}

fn request() -> WorkerDelegationRequest {
    WorkerDelegationRequest {
        user_id: "user-1".to_owned(),
        worker_id: "worker-1".to_owned(),
        generation: 1,
        run_id: "run-1".to_owned(),
        thread_id: "thread-1".to_owned(),
        parent_conversation_id: "conversation-parent".to_owned(),
        conversation_id: Some("conversation-worker".to_owned()),
        may_delegate: false,
    }
}

fn active_store_and_actor(authority: &DelegationAuthority) -> (Store, DelegatedActor) {
    let store = exec_domain::store::test_support::store_with_conversation();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO conversations(
               id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at
             ) VALUES('conversation-worker','thread-1','user-1','Worker','codex','generated','ready',1,1)",
            [],
        )
        .unwrap();
    let AdmissionOutcome::Admitted(admission) = store
        .admit_worker(&AdmitWorker {
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id: "conversation-1",
            role_id: "reviewer",
            role_name: "Reviewer",
            mutation_capability: MutationCapability::ReadOnly,
            planner_capability: false,
            candidate_position: 0,
            interface_mode: InterfaceMode::Managed,
            harness_id: "codex",
            model_id: None,
            model_effort: None,
            title: "Inspect",
            task: "Inspect the change.",
            exec_task_id: None,
            delegation_receipt_id: None,
            limits: AdmissionLimits {
                max_active_workers: 4,
                max_active_mutation_workers: 1,
                delegation_enabled: true,
            },
            now_ms: 1,
        })
        .unwrap()
    else {
        panic!("fixture worker must be admitted");
    };
    store
        .bind_worker_attempt(
            &admission.worker_id,
            admission.generation,
            Some("conversation-worker"),
            None,
            2,
        )
        .unwrap();
    let environment = authority
        .issue_for(
            principal(),
            None,
            WorkerDelegationRequest {
                worker_id: admission.worker_id,
                generation: admission.generation,
                run_id: admission.run_id,
                thread_id: "thread-1".to_owned(),
                parent_conversation_id: "conversation-1".to_owned(),
                conversation_id: Some("conversation-worker".to_owned()),
                ..request()
            },
        )
        .unwrap();
    let actor = authority.authenticate(&environment.capability, 0).unwrap();
    (store, actor)
}

#[test]
fn a_root_chat_capability_delegates_without_a_worker_attempt() {
    use exec_domain::harness_host::runtime::WorkerCapabilityRevoker;

    let authority = DelegationAuthority::new(Path::new("/tmp/execd.sock"), None);
    // A store with no admitted worker at all: the root chat is the top of the
    // tree, so it must delegate without any worker attempt backing it.
    let store = exec_domain::store::test_support::store_with_conversation();
    let environment = authority
        .issue_root(
            principal(),
            "thread-1".to_owned(),
            "conversation-root".to_owned(),
        )
        .unwrap();
    let actor = authority.authenticate(&environment.capability, 0).unwrap();
    assert!(actor.root);
    assert!(actor.may_delegate);

    // It may start a worker, and the run it creates is parented on the chat.
    let started = authority
        .authorize(
            &actor,
            &principal(),
            &store,
            "orchestration_start_worker",
            serde_json::json!({ "role_id": "planner", "task": "Draft a plan." }),
            0,
        )
        .unwrap();
    assert_eq!(
        started.payload["parent_conversation_id"],
        "conversation-root"
    );
    assert_eq!(started.payload["thread_id"], "thread-1");

    // The root orchestrator sees the whole thread, not one worker's subtree.
    let status = authority
        .authorize(
            &actor,
            &principal(),
            &store,
            "orchestration_get_thread",
            serde_json::json!({}),
            0,
        )
        .unwrap();
    assert!(!status.filter_status_to_worker);

    let worker_list = authority
        .authorize(
            &actor,
            &principal(),
            &store,
            "run_list_workers",
            serde_json::json!({ "thread_id": "forged", "limit": 20 }),
            0,
        )
        .unwrap();
    assert_eq!(worker_list.payload["thread_id"], "thread-1");
    assert_eq!(worker_list.payload["limit"], 20);

    // It is not a worker, so it cannot stop itself as one.
    assert!(authority
        .authorize(
            &actor,
            &principal(),
            &store,
            "orchestration_stop_worker",
            serde_json::json!({}),
            0,
        )
        .is_err());

    // Closing the chat revokes the badge at once, the same path a worker uses.
    authority.revoke_conversation("conversation-root");
    assert!(authority.authenticate(&environment.capability, 0).is_none());
}

#[test]
fn signed_capability_is_bound_to_one_live_worker() {
    let authority = DelegationAuthority::new(Path::new("/tmp/execd.sock"), None);
    let environment = authority.issue_for(principal(), None, request()).unwrap();
    let actor = authority.authenticate(&environment.capability, 0).unwrap();
    assert_eq!(actor.worker_id, "worker-1");
    assert!(authority
        .authenticate(&format!("{}x", environment.capability), 0)
        .is_none());
    assert!(authority
        .authenticate(&environment.capability, actor.expires_at_ms)
        .is_none());
    authority.revoke_worker("worker-1", 1);
    assert!(authority.authenticate(&environment.capability, 0).is_none());
}

#[test]
fn a_restarted_root_controls_only_its_durable_children() {
    let authority = DelegationAuthority::new(Path::new("/tmp/execd.sock"), None);
    let (store, worker) = active_store_and_actor(&authority);
    let root_environment = authority
        .issue_root(
            principal(),
            worker.thread_id.clone(),
            worker.parent_conversation_id.clone(),
        )
        .unwrap();
    let root = authority
        .authenticate(&root_environment.capability, 0)
        .unwrap();

    let status = authority
        .authorize(
            &root,
            &principal(),
            &store,
            "run_delegation_status",
            serde_json::json!({ "worker_id": worker.worker_id }),
            0,
        )
        .unwrap();
    assert_eq!(status.payload["worker_id"], worker.worker_id);

    assert!(authority
        .authorize(
            &root,
            &principal(),
            &store,
            "run_delegation_status",
            serde_json::json!({ "worker_id": "other-worker" }),
            0,
        )
        .is_err());
}

#[test]
fn worker_payloads_are_closed_and_server_shaped() {
    let authority = DelegationAuthority::new(Path::new("/tmp/execd.sock"), None);
    let (store, actor) = active_store_and_actor(&authority);
    let status = authority
        .authorize(
            &actor,
            &principal(),
            &store,
            "orchestration_get_thread",
            serde_json::json!({}),
            0,
        )
        .unwrap();
    assert_eq!(
        status.payload,
        serde_json::json!({ "thread_id": "thread-1" })
    );
    assert!(status.filter_status_to_worker);
    let own_status = authority
        .authorize(
            &actor,
            &principal(),
            &store,
            "run_delegation_status",
            serde_json::json!({ "worker_id": actor.worker_id }),
            0,
        )
        .unwrap();
    assert_eq!(own_status.payload["worker_id"], actor.worker_id);
    assert!(!own_status.filter_status_to_worker);
    assert!(authority
        .authorize(
            &actor,
            &principal(),
            &store,
            "run_delegation_status",
            serde_json::json!({ "worker_id": "other-worker" }),
            0,
        )
        .is_err());
    for (operation, payload) in [
        (
            "orchestration_stop_worker",
            serde_json::json!({ "worker_id": "forged" }),
        ),
        (
            "orchestration_start_worker",
            serde_json::json!({ "role_id": "reviewer", "task": "forged" }),
        ),
        (
            "orchestration_send_worker_message",
            serde_json::json!({ "worker_id": "other-worker", "text": "forged" }),
        ),
    ] {
        assert!(authority
            .authorize(&actor, &principal(), &store, operation, payload, 0)
            .is_err());
    }
    assert!(authority
        .authorize(
            &actor,
            &principal(),
            &store,
            "run_list_workers",
            serde_json::json!({ "thread_id": "thread-1" }),
            0,
        )
        .is_err());

    let planner_environment = authority
        .issue_for(
            principal(),
            None,
            WorkerDelegationRequest {
                worker_id: actor.worker_id.clone(),
                generation: actor.generation,
                run_id: actor.run_id.clone(),
                thread_id: actor.thread_id.clone(),
                parent_conversation_id: actor.parent_conversation_id.clone(),
                conversation_id: actor.conversation_id.clone(),
                may_delegate: true,
                ..request()
            },
        )
        .unwrap();
    let planner = authority
        .authenticate(&planner_environment.capability, 0)
        .unwrap();
    let child = authority
        .authorize(
            &planner,
            &principal(),
            &store,
            "orchestration_start_worker",
            serde_json::json!({ "role_id": "reviewer", "task": "inspect" }),
            0,
        )
        .unwrap();
    assert_eq!(
        child.payload["parent_conversation_id"],
        "conversation-worker"
    );
    assert_eq!(child.payload["thread_id"], "thread-1");
}
