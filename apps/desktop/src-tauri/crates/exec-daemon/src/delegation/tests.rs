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
        run_dir: "/tmp/exec-run-1".to_owned(),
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

// A spawned orchestrator, minted exactly the way production mints it, must be
// able to start its own children up to the depth cap. This exercises the whole
// recursive tree: control root -> sub-orchestrator (depth 1) -> sub-sub (depth
// 2) -> leaf (depth 3), and refuses a fourth level.
#[test]
fn a_spawned_orchestrator_delegates_up_to_the_depth_cap() {
    use exec_domain::orchestration::delegation_policy::production_may_delegate;
    use exec_domain::store::orchestration::{ControlRunRequest, WorkerRole};

    let authority = DelegationAuthority::new(Path::new("/tmp/execd.sock"), None);
    let store = exec_domain::store::test_support::store_with_conversation();
    let control = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Coordinate the tree.",
            now_ms: 1,
        })
        .unwrap();

    // Admit an orchestrator under `parent`, mint its capability the way the
    // managed spawn path does, and return the authenticated actor.
    let spawn = |parent: &str, position: i64| -> DelegatedActor {
        let AdmissionOutcome::Admitted(admission) = store
            .admit_worker_under_parent(
                &AdmitWorker {
                    user_id: "user-1",
                    thread_id: "thread-1",
                    parent_conversation_id: "conversation-1",
                    role_id: "planner",
                    role_name: "Planner",
                    mutation_capability: MutationCapability::ReadOnly,
                    planner_capability: true,
                    candidate_position: 0,
                    interface_mode: InterfaceMode::Managed,
                    harness_id: "codex",
                    model_id: None,
                    model_effort: None,
                    title: "Coordinate",
                    task: "Coordinate a slice of work.",
                    exec_task_id: None,
                    delegation_receipt_id: None,
                    limits: AdmissionLimits {
                        max_active_workers: 16,
                        max_active_mutation_workers: 4,
                        delegation_enabled: true,
                    },
                    now_ms: 1,
                },
                parent,
                WorkerRole::Orchestrator,
            )
            .unwrap()
        else {
            panic!("orchestrator must be admitted under {parent}");
        };
        let conversation = format!("conversation-{}", admission.worker_id);
        store
            .lock_connection()
            .unwrap()
            .execute(
                "INSERT INTO conversations(
                   id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at
                 ) VALUES(?1,'thread-1','user-1','Sub','codex','generated','ready',1,1)",
                [&conversation],
            )
            .unwrap();
        store
            .bind_worker_attempt(
                &admission.worker_id,
                admission.generation,
                Some(&conversation),
                None,
                position,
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
                    conversation_id: Some(conversation),
                    // The production mint decides whether this child carries
                    // further-delegation rights.
                    may_delegate: production_may_delegate(true),
                    ..request()
                },
            )
            .unwrap();
        authority.authenticate(&environment.capability, 0).unwrap()
    };

    // Depth 1: a direct child of the control root may start work.
    let level_1 = spawn(&control.worker_id, 2);
    let child = authority.authorize(
        &level_1,
        &principal(),
        &store,
        "orchestration_start_worker",
        serde_json::json!({ "role_id": "reviewer", "task": "inspect" }),
        0,
    );
    assert!(
        child.is_ok(),
        "a spawned depth-1 orchestrator must start children, got error {:?}",
        child.err().map(|error| error.code)
    );

    // Depth 2 may still delegate; depth 3 is a leaf and must be refused.
    let level_2 = spawn(&level_1.worker_id, 3);
    assert!(authority
        .authorize(
            &level_2,
            &principal(),
            &store,
            "orchestration_start_worker",
            serde_json::json!({ "role_id": "reviewer", "task": "inspect" }),
            0,
        )
        .is_ok());
    let level_3 = spawn(&level_2.worker_id, 4);
    let refused = authority.authorize(
        &level_3,
        &principal(),
        &store,
        "orchestration_start_worker",
        serde_json::json!({ "role_id": "reviewer", "task": "inspect" }),
        0,
    );
    assert!(
        refused.is_err(),
        "a depth-3 leaf must be refused a fourth level"
    );
}

#[test]
fn a_root_chat_capability_delegates_without_a_worker_attempt() {
    use exec_domain::harness_host::runtime::WorkerCapabilityRevoker;

    let authority = DelegationAuthority::new(Path::new("/tmp/execd.sock"), None);
    // A root gets a durable control node before it can start children. The
    // root node is a live attempt, but it is not an ordinary child worker.
    let store = exec_domain::store::test_support::store_with_conversation();
    let control = store
        .ensure_control_run(exec_domain::store::orchestration::ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Coordinate the work.",
            now_ms: 1,
        })
        .unwrap();
    let environment = authority
        .issue_root(
            principal(),
            "thread-1".to_owned(),
            "conversation-1".to_owned(),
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
    assert_eq!(started.payload["parent_conversation_id"], "conversation-1");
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
    authority.revoke_conversation("conversation-1");
    assert!(authority.authenticate(&environment.capability, 0).is_none());
    assert_eq!(
        store
            .worker_depth(&control.run_id, &control.worker_id)
            .unwrap(),
        Some(0)
    );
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
fn file_proofs_reject_forged_and_stale_worker_envelopes() {
    let authority = DelegationAuthority::new(Path::new("/tmp/execd.sock"), None);
    let (store, actor) = active_store_and_actor(&authority);
    let capability = authority
        .file_capabilities
        .lock()
        .unwrap()
        .get(&file_key_for(&actor))
        .unwrap()
        .clone();
    let body = b"canonical file request";
    let signature = sign_file_request_for_test(
        &capability,
        &actor.run_id,
        &actor.worker_id,
        actor.generation,
        body,
    );
    assert_eq!(
        authority
            .authenticate_file_envelope(
                &store,
                &FileEnvelopeProof {
                    run_id: &actor.run_id,
                    worker_id: &actor.worker_id,
                    generation: actor.generation,
                    canonical: body,
                    signature: &signature,
                },
            )
            .as_ref()
            .map(|authenticated| &authenticated.worker_id),
        Some(&actor.worker_id)
    );

    let mut forged = signature;
    forged[0] ^= 0x80;
    assert!(authority
        .authenticate_file_envelope(
            &store,
            &FileEnvelopeProof {
                run_id: &actor.run_id,
                worker_id: &actor.worker_id,
                generation: actor.generation,
                canonical: body,
                signature: &forged,
            },
        )
        .is_none());

    let stale_generation = actor.generation + 1;
    let stale_signature = sign_file_request_for_test(
        &capability,
        &actor.run_id,
        &actor.worker_id,
        stale_generation,
        body,
    );
    assert!(authority
        .authenticate_file_envelope(
            &store,
            &FileEnvelopeProof {
                run_id: &actor.run_id,
                worker_id: &actor.worker_id,
                generation: stale_generation,
                canonical: body,
                signature: &stale_signature,
            },
        )
        .is_none());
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
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET role='orchestrator' WHERE id=?1",
            [&actor.worker_id],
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

    let delegated = authority
        .authorize(
            &planner,
            &principal(),
            &store,
            "orchestration_start_delegated_worker",
            serde_json::json!({
                "role_id": "reviewer",
                "task": "inspect",
                "thread": "forged-thread",
                "thread_id": "also-forged-thread",
            }),
            0,
        )
        .unwrap();
    assert_eq!(delegated.payload["thread_id"], "thread-1");
}

#[test]
fn worker_status_self_alias_is_authorized_as_the_actor() {
    let authority = DelegationAuthority::new(Path::new("/tmp/execd.sock"), None);
    let (store, actor) = active_store_and_actor(&authority);

    let status = authority
        .authorize(
            &actor,
            &principal(),
            &store,
            "run_delegation_status",
            serde_json::json!({ "worker_id": "self" }),
            0,
        )
        .expect("self is the capability-bound actor");

    assert_eq!(status.payload["worker_id"], actor.worker_id);
}

#[test]
fn worker_stop_self_alias_is_authorized_as_the_actor() {
    let authority = DelegationAuthority::new(Path::new("/tmp/execd.sock"), None);
    let (store, actor) = active_store_and_actor(&authority);

    let stop = authority
        .authorize(
            &actor,
            &principal(),
            &store,
            "orchestration_stop_worker",
            serde_json::json!({ "worker_id": "self" }),
            0,
        )
        .expect("self is the capability-bound actor");

    assert_eq!(stop.payload["worker_id"], actor.worker_id);
}

#[test]
fn authorization_preserves_delivery_identity_and_question_answer_identity() {
    let authority = DelegationAuthority::new(Path::new("/tmp/execd.sock"), None);
    let (store, actor) = active_store_and_actor(&authority);
    let report = authority
        .authorize(
            &actor,
            &principal(),
            &store,
            "orchestration_report_worker",
            serde_json::json!({
                "worker_id": actor.worker_id,
                "generation": actor.generation,
                "summary": "done",
                "request_id": "report-1",
                "kind": "final",
            }),
            0,
        )
        .unwrap();
    assert_eq!(report.payload["request_id"], "report-1");
    assert_eq!(report.payload["kind"], "final");

    let omitted_identity_report = authority
        .authorize(
            &actor,
            &principal(),
            &store,
            "orchestration_report_worker",
            serde_json::json!({ "summary": "done without flags" }),
            0,
        )
        .unwrap();
    assert_eq!(
        omitted_identity_report.payload["worker_id"],
        actor.worker_id
    );
    assert_eq!(
        omitted_identity_report.payload["generation"],
        actor.generation
    );

    let question = authority
        .authorize(
            &actor,
            &principal(),
            &store,
            "orchestration_ask_parent",
            serde_json::json!({
                "worker_id": actor.worker_id,
                "generation": actor.generation,
                "question": "Which branch?",
                "request_id": "question-1",
            }),
            0,
        )
        .unwrap();
    assert_eq!(question.payload["request_id"], "question-1");

    let self_identity_question = authority
        .authorize(
            &actor,
            &principal(),
            &store,
            "orchestration_ask_parent",
            serde_json::json!({
                "worker_id": "self",
                "question": "Which branch?",
            }),
            0,
        )
        .unwrap();
    assert_eq!(self_identity_question.payload["worker_id"], actor.worker_id);
    assert_eq!(
        self_identity_question.payload["generation"],
        actor.generation
    );

    let root_environment = authority
        .issue_root(
            principal(),
            actor.thread_id.clone(),
            actor.parent_conversation_id.clone(),
        )
        .unwrap();
    let root = authority
        .authenticate(&root_environment.capability, 0)
        .unwrap();
    let answer = authority
        .authorize(
            &root,
            &principal(),
            &store,
            "orchestration_send_worker_message",
            serde_json::json!({
                "worker_id": actor.worker_id,
                "text": "feature/auth",
                "question_id": "question-1",
            }),
            0,
        )
        .unwrap();
    assert_eq!(answer.payload["question_id"], "question-1");
}
