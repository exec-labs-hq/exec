use rusqlite::params;

use super::message_fixture::NOW;
use super::send_fixture::{bound_swarm, conversation_of, outgoing};
use crate::orchestration::message::{MessageKind, Outcome, ResultSource};
use crate::orchestration::types::OrchestrationAccess;
use crate::store::mcp_capabilities::CapabilityGrant;

fn phase(swarm: &super::message_fixture::Swarm, id: &str) -> String {
    swarm
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT turn_phase FROM orchestration_workers WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .unwrap()
}

fn grant(swarm: &super::message_fixture::Swarm, conversation: &str) {
    swarm
        .store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            conversation,
            &CapabilityGrant {
                run_id: Some(swarm.run_id.clone()),
                orchestration: OrchestrationAccess::Member,
                deadline_at_ms: NOW + 3_600_000,
            },
            NOW,
        )
        .unwrap();
}

#[test]
fn a_result_settles_the_sender_and_leaves_it_able_only_to_read_back() {
    let swarm = bound_swarm();
    let conversation = conversation_of(&swarm, &swarm.leaf);
    grant(&swarm, &conversation);
    let mut result = outgoing("parent", MessageKind::Result, "r1");
    result.metrics = Some(serde_json::json!({ "p99_ms": 1.4 }));

    let receipt = swarm.say(&swarm.leaf, &result).unwrap();

    assert!(receipt.settled);
    let stored = &receipt.delivered[0].message;
    assert_eq!(
        (stored.outcome, stored.result_source),
        (Some(Outcome::Ok), Some(ResultSource::Reported))
    );
    assert_eq!(stored.metrics_json.as_deref(), Some(r#"{"p99_ms":1.4}"#));
    assert_eq!(phase(&swarm, &swarm.leaf.id), "settling");
    assert!(
        super::gate::ensure_open(&swarm.store.lock_connection().unwrap(), &swarm.leaf.id).is_err(),
        "a finished agent admits no more children"
    );
    let access: String = swarm
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT orchestration FROM mcp_conversation_capabilities WHERE conversation_id = ?1",
            params![conversation],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(access, "readback");

    let repeat = swarm.say(&swarm.leaf, &result).unwrap();
    assert!(repeat.delivered[0].replayed && !repeat.settled);
    assert_eq!(repeat.delivered[0].message.message_id, stored.message_id);
    assert_eq!(
        swarm.code(&swarm.leaf, &outgoing("parent", MessageKind::Result, "r2")),
        "already_settled"
    );
    assert_eq!(
        swarm.code(&swarm.leaf, &outgoing("parent", MessageKind::Status, "s1")),
        "already_settled"
    );
}

#[test]
fn a_lead_cannot_finish_while_it_has_children() {
    let swarm = bound_swarm();
    let result = outgoing("parent", MessageKind::Result, "r1");
    let refused = swarm.say(&swarm.a, &result).unwrap_err();
    assert_eq!(
        (refused.code, refused.retryable),
        ("children_outstanding", true)
    );
    assert_eq!(phase(&swarm, &swarm.a.id), "running");

    swarm.exec(
        "UPDATE orchestration_workers SET state = 'completed' WHERE id = ?1",
        params![swarm.leaf.id],
    );
    assert!(swarm.say(&swarm.a, &result).unwrap().settled);
}

#[test]
fn queued_children_also_keep_a_lead_from_finishing() {
    let swarm = bound_swarm();
    swarm.exec(
        "UPDATE orchestration_workers SET state = 'completed' WHERE id = ?1",
        params![swarm.leaf.id],
    );
    swarm.exec(
        "INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,created_at_ms,parent_worker_id)
         VALUES('q1','user-1','thread-1','conversation-1','builtin_investigator','Look.','Queued',1,?1)",
        params![swarm.a.id],
    );
    assert_eq!(
        swarm.code(&swarm.a, &outgoing("parent", MessageKind::Result, "r1")),
        "children_outstanding"
    );
}

#[test]
fn an_isolated_worker_must_bring_the_commit_of_its_end_state() {
    let swarm = bound_swarm();
    swarm.exec("UPDATE orchestration_workers SET isolation = 'worktree', child_worktree_id = 'wt_b' WHERE id = ?1", params![swarm.b.id]);
    let result = outgoing("parent", MessageKind::Result, "r1");
    assert_eq!(swarm.code(&swarm.b, &result), "invalid_arguments");
    let bad = swarm
        .say_at(&swarm.b, &result, Some("--output=x"), NOW)
        .unwrap_err();
    assert_eq!(bad.details["field"], "resultCommitSha");

    swarm
        .say_at(&swarm.b, &result, Some(&"ab".repeat(20)), NOW)
        .unwrap();
    let stored: String = swarm
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT result_commit_sha FROM orchestration_workers WHERE id = ?1",
            params![swarm.b.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(stored, "ab".repeat(20));
}

#[test]
fn a_result_goes_only_to_the_parent_and_is_never_refused_for_a_full_inbox() {
    let swarm = bound_swarm();
    assert_eq!(
        swarm.code(&swarm.b, &outgoing("/root/a", MessageKind::Result, "r1")),
        "not_related"
    );
    for n in 0..100 {
        swarm.exec(
            "INSERT INTO orchestration_messages(message_id,run_id,run_seq,from_kind,from_path,to_worker_id,to_path,relation,kind,authority,text,artifacts_json,idempotency_key,created_at_ms)
             VALUES(?1,?2,?3,'agent','/root/a/leaf',?4,'/root','child','hint','advisory','x','[]',?1,1)",
            params![format!("msg_{n}"), swarm.run_id, n + 1, swarm.root.id],
        );
    }
    swarm.exec(
        "UPDATE runs SET message_seq = 100 WHERE id = ?1",
        params![swarm.run_id],
    );
    assert_eq!(
        swarm.code(&swarm.b, &outgoing("parent", MessageKind::Hint, "h")),
        "inbox_full"
    );
    assert!(
        swarm
            .say(&swarm.b, &outgoing("parent", MessageKind::Result, "r"))
            .unwrap()
            .settled
    );
}
