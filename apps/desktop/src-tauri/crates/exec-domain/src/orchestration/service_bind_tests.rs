//! What the engine records as it launches a worker: bind (T5) and seed (T7).

use super::service_delegate_fixture::{delegation, racer, role, writer, Delegation};
use crate::orchestration::types::OrchestrationAccess;
use crate::store::mcp_capabilities::ConversationScope;
use crate::store::orchestration::Bind;

const NOW: i64 = 1_700_000_000_000;

fn scope(d: &Delegation, secret: &str) -> ConversationScope {
    d.swarm
        .store
        .verify_conversation_capability(secret, NOW)
        .unwrap()
        .expect("a live capability")
}

#[test]
fn binding_runs_the_attempt_and_issues_the_capability_in_one_step() {
    let d = delegation();
    let reply = d
        .delegate(vec![
            role("r1", "reviewer"),
            super::service_delegate_fixture::role("p1", "planner"),
        ])
        .unwrap();
    let (leaf, lead) = (&reply.receipts[0].worker_id, &reply.receipts[1].worker_id);

    let leaf_secret = d
        .bind(leaf, true)
        .expect("a leaf with tools gets a capability");
    let lead_secret = d.bind(lead, true).expect("so does a lead");

    assert_eq!(
        scope(&d, &leaf_secret).orchestration,
        OrchestrationAccess::Member
    );
    assert_eq!(
        scope(&d, &lead_secret).orchestration,
        OrchestrationAccess::Delegate
    );
    assert_eq!(
        scope(&d, &leaf_secret).run_id.as_deref(),
        Some(d.swarm.run_id.as_str())
    );
    assert_eq!(
        d.text(&format!(
            "SELECT state FROM orchestration_worker_attempts WHERE worker_id = '{leaf}'"
        )),
        "running"
    );
    assert_eq!(
        d.text(&format!(
            "SELECT state FROM orchestration_workers WHERE id = '{leaf}'"
        )),
        "active"
    );
    assert_eq!(d.text(&format!("SELECT child_conversation_id FROM orchestration_worker_attempts WHERE worker_id = '{leaf}'")), d.conversation_of(leaf));
    assert!(
        d.service
            .delegate(
                &d.conversation_of(lead),
                &super::service::DelegateRequest {
                    items: vec![role("helper", "reviewer")],
                    window: None
                },
                NOW
            )
            .is_ok(),
        "a lead's new capability lets it delegate"
    );
}

#[test]
fn an_agent_without_tools_gets_no_capability_and_a_stale_binder_loses() {
    let d = delegation();
    let reply = d.delegate(vec![role("r1", "reviewer")]).unwrap();
    let id = &reply.receipts[0].worker_id;
    assert_eq!(d.bind(id, false), None);
    let count: i64 = d.count(
        "SELECT COUNT(*) FROM mcp_conversation_capabilities WHERE conversation_id LIKE 'conv-w_%'",
    );
    assert_eq!(count, 0);

    let second = d
        .swarm
        .store
        .orchestration_bind(id, 1, &d.conversation_of(id), None, Some(NOW + 1000), NOW)
        .unwrap();
    assert_eq!(second, Bind::Stale, "the attempt is already running");
    assert_eq!(d.count("SELECT COUNT(*) FROM mcp_conversation_capabilities WHERE conversation_id LIKE 'conv-w_%'"), 0, "a loser issues nothing");
}

#[test]
fn a_writer_is_marked_as_possibly_having_changed_files_from_the_moment_it_runs() {
    let d = delegation();
    let ids = d.start(vec![writer("w1"), role("r1", "reviewer")]);
    assert_eq!(
        d.count(&format!(
            "SELECT may_have_mutated FROM orchestration_worker_attempts WHERE worker_id = '{}'",
            ids[0]
        )),
        1
    );
    assert_eq!(
        d.count(&format!(
            "SELECT may_have_mutated FROM orchestration_worker_attempts WHERE worker_id = '{}'",
            ids[1]
        )),
        0
    );
}

#[test]
fn seeding_is_recorded_only_for_the_current_attempt_that_holds_its_lease() {
    let d = delegation();
    let ids = d.start(vec![racer("opt_a"), role("r1", "reviewer")]);
    d.seed(&ids[0]);
    let facts = d
        .swarm
        .store
        .orchestration_worktree(&ids[0])
        .unwrap()
        .unwrap();
    assert_eq!(
        facts.worktree_path.as_deref(),
        Some(format!("/tmp/rsi/{}", ids[0]).as_str())
    );
    assert_eq!(
        (facts.base_commit_sha, facts.seed_commit_sha),
        (Some("a".repeat(40)), Some("b".repeat(40)))
    );
    assert_eq!(facts.worktree_id, format!("wt_{}", ids[0]));

    let store = &d.swarm.store;
    let (base, seed) = ("a".repeat(40), "b".repeat(40));
    assert_eq!(
        store
            .orchestration_record_seeded(&ids[0], 2, "/x", &base, &seed)
            .unwrap_err()
            .code,
        "stale_attempt",
        "a newer attempt owns it"
    );
    assert_eq!(
        store
            .orchestration_record_seeded(&ids[1], 1, "/x", &base, &seed)
            .unwrap_err()
            .code,
        "stale_attempt",
        "a shared worker has no worktree"
    );
    d.finalize(&ids[0], super::service::Ending::Failed("provider_error"))
        .unwrap();
    assert!(store.orchestration_worktree(&ids[1]).unwrap().is_none());
}

#[test]
fn an_isolated_agent_and_the_helpers_under_it_work_in_its_worktree_and_nobody_else_does() {
    let d = delegation();
    d.make_lead(&d.swarm.a.id);
    let ids = d.start(vec![racer("opt_a"), role("r1", "reviewer")]);
    d.seed(&ids[0]);
    let store = &d.swarm.store;
    let workspace = |conversation: &str| {
        store
            .orchestration_isolated_workspace("user-1", conversation)
            .unwrap()
    };

    let racer_workspace = workspace(&d.conversation_of(&ids[0])).unwrap();
    assert_eq!(racer_workspace.path, format!("/tmp/rsi/{}", ids[0]));
    assert_eq!(
        racer_workspace.thread_id, "thread-1",
        "it belongs to the chat that started it"
    );
    assert_eq!(
        workspace(&d.conversation_of(&ids[1])),
        None,
        "a shared worker uses the chat's worktree"
    );
    assert_eq!(workspace("conversation-1"), None, "so does the chat");
    assert_eq!(workspace("conv-nobody"), None);
    assert_eq!(
        store
            .orchestration_isolated_workspace("user-2", &d.conversation_of(&ids[0]))
            .unwrap(),
        None,
        "another person's call never resolves it"
    );

    // A helper the racer started shares the racer's worktree.
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET role = 'orchestrator' WHERE id = ?1",
            [&ids[0]],
        )
        .unwrap();
    let helper = d
        .service
        .delegate(
            &d.conversation_of(&ids[0]),
            &super::service::DelegateRequest {
                items: vec![role("helper", "reviewer")],
                window: None,
            },
            NOW,
        )
        .unwrap();
    d.bind(&helper.receipts[0].worker_id, true);
    assert_eq!(
        workspace(&d.conversation_of(&helper.receipts[0].worker_id)),
        Some(racer_workspace)
    );

    d.finalize(&ids[0], super::service::Ending::Failed("provider_error"))
        .unwrap();
    assert_eq!(
        workspace(&d.conversation_of(&ids[0])),
        None,
        "gone with its worktree"
    );
}
