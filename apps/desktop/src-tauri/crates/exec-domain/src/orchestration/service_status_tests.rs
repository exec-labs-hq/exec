//! What an agent reads of its subtree, its parent, and its inbox.

use super::message::MessageKind;
use super::service_delegate_fixture::{
    delegation, racer, role, writer, Delegation, ROOT_CONVERSATION,
};
use crate::store::orchestration::{Status, StatusQuery};

const NOW: i64 = 1_700_000_000_000;

fn ask(d: &Delegation, conversation: &str, query: StatusQuery) -> Status {
    d.service
        .status(
            conversation,
            &StatusQuery {
                roster: true,
                ..query
            },
            NOW,
        )
        .unwrap()
}

fn states(status: &Status) -> Vec<(String, String)> {
    status
        .roster
        .iter()
        .map(|r| (r.path.clone(), r.state.clone()))
        .collect()
}

#[test]
fn an_agent_sees_itself_its_parent_and_what_it_started() {
    let d = delegation();
    d.start(vec![writer("w1")]);

    let status = ask(&d, ROOT_CONVERSATION, StatusQuery::default());
    assert_eq!(
        (status.me.path.as_str(), status.me.state.as_str()),
        ("/root", "running")
    );
    assert!(status.parent.is_none());
    let w1 = status.roster.iter().find(|r| r.path == "/root/w1").unwrap();
    assert_eq!(
        (w1.state.as_str(), w1.isolation.as_str(), w1.mode.as_deref()),
        ("running", "shared", Some("managed"))
    );
    assert!(w1.holds_write_lease);
    assert_eq!(status.write_lease_holder.as_deref(), Some("/root/w1"));
    assert_eq!(w1.depth, 1);

    let from_child = ask(&d, "conv-worker-a", StatusQuery::default());
    assert_eq!(from_child.parent.as_ref().unwrap().path, "/root");
    assert!(
        from_child
            .roster
            .iter()
            .all(|r| r.path.starts_with("/root/a/")),
        "a child never sees its siblings"
    );
}

#[test]
fn each_visible_state_is_derived_from_the_ledger() {
    let d = delegation();
    let mut dependent = role("verify", "reviewer");
    dependent.depends_on = vec!["w1".into()];
    let ids = d.start(vec![
        writer("w1"),
        writer("w2"),
        dependent,
        role("r1", "reviewer"),
        role("r2", "reviewer"),
        role("r3", "reviewer"),
        role("r4", "reviewer"),
    ]);
    let sql = |q: &str| {
        d.swarm
            .store
            .lock_connection()
            .unwrap()
            .execute(q, [])
            .unwrap()
    };
    // r1 asks a question, r2's turn ended and it waits, r3 is idle, r4 is settling.
    d.say(&ids[3], "parent", MessageKind::Question, "q", None)
        .unwrap();
    sql("UPDATE orchestration_workers SET turn_phase = 'waiting' WHERE name = 'r2'");
    sql("UPDATE orchestration_workers SET turn_phase = 'idle' WHERE name = 'r3'");
    sql("UPDATE orchestration_workers SET turn_phase = 'settling' WHERE name = 'r4'");

    let status = ask(&d, ROOT_CONVERSATION, StatusQuery::default());
    let state_of = |path: &str| {
        status
            .roster
            .iter()
            .find(|r| r.path == path)
            .map(|r| r.state.clone())
    };
    assert_eq!(state_of("/root/r1").as_deref(), Some("asking"));
    assert_eq!(state_of("/root/r2").as_deref(), Some("waiting"));
    assert_eq!(state_of("/root/r3").as_deref(), Some("idle"));
    assert_eq!(state_of("/root/r4").as_deref(), Some("finishing"));
    assert_eq!(state_of("/root/w1").as_deref(), Some("running"));
    assert_eq!(
        state_of("/root/w2").as_deref(),
        Some("queued"),
        "the pen is taken"
    );
    assert_eq!(state_of("/root/verify").as_deref(), Some("blocked"));
    assert_eq!(
        status
            .roster
            .iter()
            .find(|r| r.path == "/root/r1")
            .unwrap()
            .open_questions,
        1
    );
    assert!(status
        .roster
        .iter()
        .find(|r| r.path == "/root/w2")
        .unwrap()
        .queued_for_ms
        .is_some());
}

#[test]
fn a_quiet_worker_is_quiet_and_a_finished_one_is_done_failed_or_stopped() {
    let d = delegation();
    let ids = d.start(vec![
        role("r1", "reviewer"),
        role("r2", "reviewer"),
        role("r3", "reviewer"),
        role("r4", "reviewer"),
    ]);
    d.swarm
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET updated_at_ms = 1 WHERE name = 'r1'",
            [],
        )
        .unwrap();
    d.say(&ids[1], "parent", MessageKind::Result, "ok", None)
        .unwrap();
    d.finalize(&ids[1], super::service::Ending::Reported)
        .unwrap();
    d.finalize(&ids[2], super::service::Ending::Failed("provider_error"))
        .unwrap();
    d.finalize(&ids[3], super::service::Ending::Failed("expired"))
        .unwrap();

    let status = ask(&d, ROOT_CONVERSATION, StatusQuery::default());
    let got: std::collections::BTreeMap<_, _> = states(&status).into_iter().collect();
    assert_eq!(got["/root/r1"], "quiet");
    assert_eq!(got["/root/r2"], "done");
    assert_eq!(got["/root/r3"], "failed");
    assert_eq!(got["/root/r4"], "expired");
}

#[test]
fn a_racers_commits_metrics_and_promotion_are_in_its_row() {
    let d = delegation();
    let ids = d.start(vec![racer("opt_a")]);
    d.seed(&ids[0]);
    let mut result = super::outgoing::Outgoing {
        to: "parent".into(),
        kind: MessageKind::Result,
        text: "faster".into(),
        re: None,
        interrupt: false,
        artifacts: vec![],
        outcome: Some(super::message::Outcome::Ok),
        metrics: Some(serde_json::json!({ "p99_ms": 1.4 })),
        key: "r".into(),
    };
    result.key = "r".into();
    d.service
        .send(
            &d.conversation_of(&ids[0]),
            &result,
            Some(&"d".repeat(40)),
            NOW,
        )
        .unwrap();

    let row = ask(&d, ROOT_CONVERSATION, StatusQuery::default())
        .roster
        .into_iter()
        .find(|r| r.path == "/root/opt_a")
        .unwrap();

    assert_eq!(row.isolation, "worktree");
    assert_eq!(
        row.worktree_id.as_deref(),
        Some(format!("wt_{}", ids[0]).as_str())
    );
    assert_eq!(row.port_offset, Some(10));
    assert_eq!(
        (row.base_commit_sha, row.result_commit_sha),
        (Some("a".repeat(40)), Some("d".repeat(40)))
    );
    assert_eq!(row.metrics, Some(serde_json::json!({ "p99_ms": 1.4 })));
    assert!(!row.promoted);
}

#[test]
fn the_roster_never_leaves_the_callers_subtree() {
    let d = delegation();
    let stranger = d.service.status(
        "conv-worker-a",
        &StatusQuery {
            roster: true,
            path: Some("/root/b".into()),
            ..StatusQuery::default()
        },
        NOW,
    );
    assert_eq!(stranger.unwrap_err().code, "not_your_descendant");
    let up = d.service.status(
        "conv-worker-a",
        &StatusQuery {
            roster: true,
            path: Some("/root".into()),
            ..StatusQuery::default()
        },
        NOW,
    );
    assert_eq!(up.unwrap_err().code, "not_your_descendant");
    let missing = d.service.status(
        ROOT_CONVERSATION,
        &StatusQuery {
            roster: true,
            path: Some("/root/ghost".into()),
            ..StatusQuery::default()
        },
        NOW,
    );
    assert_eq!(missing.unwrap_err().code, "not_found");
    let nobody = d
        .service
        .status("conv-nobody", &StatusQuery::default(), NOW);
    assert_eq!(nobody.unwrap_err().code, "not_found");
}
