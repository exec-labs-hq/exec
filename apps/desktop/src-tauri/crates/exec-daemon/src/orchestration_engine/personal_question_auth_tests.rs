//! A fresh human answer authorizes one bounded tools window for the same personal worker.
use super::*;
use crate::mcp::StoreAuthority;
use exec_domain::orchestration::types::OrchestrationAccess;
use exec_domain::store::mcp_capabilities::CapabilityGrant;
use exec_domain::{Clock, SystemClock};
use exec_mcp_hub::CapabilityAuthority;
use std::sync::Arc;

const WINDOW: i64 = 12 * 3_600_000;

fn expired(h: &Harness) -> (String, String, String, String, i64) {
    let (worker, conversation) = start(h, false);
    let now = SystemClock.now_millis();
    let old = now - 25 * 3_600_000;
    let token = h
        .store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            &conversation,
            &CapabilityGrant {
                run_id: Some(h.run_id.clone()),
                orchestration: OrchestrationAccess::Member,
                deadline_at_ms: old + WINDOW,
            },
            old,
        )
        .unwrap();
    let question = h
        .service
        .send(
            &conversation,
            &Outgoing {
                to: "parent".into(),
                kind: MessageKind::Question,
                text: "Which option?".into(),
                re: None,
                interrupt: false,
                artifacts: vec![],
                outcome: None,
                metrics: None,
                key: "old-question".into(),
            },
            None,
            old + 1,
        )
        .unwrap()
        .delivered[0]
        .message
        .message_id
        .clone();
    end(h, &worker, old + 2);
    (worker, conversation, question, token, now)
}

fn answer(
    h: &Harness,
    user: &str,
    question: &str,
    key: &str,
    now: i64,
) -> Result<
    exec_domain::store::orchestration::Delivered,
    exec_domain::orchestration::refusal::ServiceRefusal,
> {
    h.service.person_send(
        user,
        &PersonSend {
            run_id: h.run_id.clone(),
            to: "/root/writer".into(),
            kind: MessageKind::Answer,
            text: "Use option A".into(),
            re: Some(question.into()),
            interrupt: false,
            key: key.into(),
        },
        now,
    )
}

fn capability(h: &Harness, conversation: &str) -> (String, String, i64, i64, Option<i64>) {
    h.store.lock_connection().unwrap().query_row(
        "SELECT token_sha256,orchestration,issued_at_ms,expires_at_ms,revoked_at_ms FROM mcp_conversation_capabilities WHERE conversation_id=?1",
        [conversation],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)),
    ).unwrap()
}

#[test]
fn personal_answer_after_25_hours_renews_same_token_and_actual_mcp_validity_once() {
    let h = personal(false);
    let (worker, conversation, question, token, now) = expired(&h);
    let authority = StoreAuthority::new(h.store.clone(), Arc::new(SystemClock));
    assert!(authority.verify(&token).is_none());
    let before = capability(&h, &conversation);
    answer(&h, "user-1", &question, "first-answer", now).unwrap();
    let scope = authority
        .verify(&token)
        .expect("a new owned human answer renews this exact worker");
    assert!(authority.still_valid(&scope));
    assert_eq!(
        scope.orchestration,
        exec_mcp_hub::OrchestrationAccess::Member
    );
    assert_eq!(scope.run_id.as_deref(), Some(h.run_id.as_str()));
    assert_eq!(scope.conversation_id, conversation);
    let renewed = capability(&h, &conversation);
    assert_eq!(
        (&renewed.0, &renewed.1, renewed.2, renewed.4),
        (&before.0, &before.1, before.2, None)
    );
    assert_eq!(renewed.3, now + WINDOW);
    assert!(
        answer(&h, "user-1", &question, "first-answer", now + 5_000)
            .unwrap()
            .replayed
    );
    assert!(answer(&h, "user-1", &question, "second-answer", now + 5_001).is_err());
    assert_eq!(capability(&h, &conversation), renewed);
    assert!(h
        .store
        .verify_conversation_capability(&token, now + WINDOW)
        .unwrap()
        .is_none());
    let result =
        crate::orchestration_engine::tests::result_msg("after-answer", "Authorized result");
    assert!(
        h.service
            .send(&scope.conversation_id, &result, None, now + 6_000)
            .unwrap()
            .settled
    );
    assert_eq!(count(&h,"SELECT COUNT(*) FROM orchestration_worker_attempts WHERE worker_id=?1 AND generation=1",&worker),1);
}

#[test]
fn personal_answer_never_renews_foreign_refused_revoked_old_or_closed_grants() {
    for guard in [
        "foreign",
        "wrong-question",
        "revoked",
        "readback",
        "old-generation",
        "closed",
        "archived",
        "lease-lost",
        "wrong-access",
        "run-closed",
        "root-closed",
    ] {
        let h = personal(false);
        let (worker, conversation, question, token, now) = expired(&h);
        let connection = h.store.lock_connection().unwrap();
        match guard {
            "revoked" => {
                connection.execute("UPDATE mcp_conversation_capabilities SET revoked_at_ms=?2 WHERE conversation_id=?1",(&conversation,now-1)).unwrap();
            }
            "readback" => {
                connection.execute("UPDATE mcp_conversation_capabilities SET orchestration='readback',readback_until_ms=?2 WHERE conversation_id=?1",(&conversation,now+WINDOW)).unwrap();
            }
            "old-generation" => {
                connection
                    .execute(
                        "UPDATE orchestration_messages SET from_generation=0 WHERE message_id=?1",
                        [&question],
                    )
                    .unwrap();
            }
            "closed" => {
                connection
                    .execute(
                        "UPDATE orchestration_workers SET turn_phase='settling' WHERE id=?1",
                        [&worker],
                    )
                    .unwrap();
            }
            "archived" => {
                connection
                    .execute(
                        "UPDATE conversations SET archived_at=1 WHERE id=?1",
                        [&h.root_conv],
                    )
                    .unwrap();
            }
            "lease-lost" => {
                connection
                    .execute(
                        "DELETE FROM worktree_write_leases WHERE holder_worker_id=?1",
                        [&worker],
                    )
                    .unwrap();
            }
            "wrong-access" => {
                connection.execute("UPDATE mcp_conversation_capabilities SET orchestration='delegate' WHERE conversation_id=?1",[&conversation]).unwrap();
            }
            "run-closed" => {
                connection
                    .execute(
                        "UPDATE runs SET children_closed_at_ms=?2 WHERE id=?1",
                        (&h.run_id, now),
                    )
                    .unwrap();
            }
            "root-closed" => {
                connection.execute("UPDATE orchestration_workers SET children_closed_at_ms=?2 WHERE run_id=?1 AND parent_worker_id IS NULL",(&h.run_id,now)).unwrap();
            }
            _ => {}
        }
        drop(connection);
        let before = capability(&h, &conversation);
        let _ = answer(
            &h,
            if guard == "foreign" {
                "other-user"
            } else {
                "user-1"
            },
            if guard == "wrong-question" {
                "missing"
            } else {
                &question
            },
            "not-renewable",
            now,
        );
        assert_eq!(capability(&h, &conversation), before, "{guard}");
        assert!(
            StoreAuthority::new(h.store.clone(), Arc::new(SystemClock))
                .verify(&token)
                .is_none(),
            "{guard}"
        );
    }
}

#[test]
fn project_and_legacy_human_answers_do_not_renew_expired_worker_grants() {
    for h in [setup(), personal(true)] {
        let (_, conversation, question, token, now) = expired(&h);
        let before = capability(&h, &conversation);
        answer(&h, "user-1", &question, "ordinary-answer", now).unwrap();
        assert_eq!(capability(&h, &conversation), before);
        assert!(StoreAuthority::new(h.store.clone(), Arc::new(SystemClock))
            .verify(&token)
            .is_none());
    }
}
