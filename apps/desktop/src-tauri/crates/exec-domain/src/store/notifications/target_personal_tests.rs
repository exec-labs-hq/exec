//! Opening a personal notice revalidates ownership and existence every time.
use super::personal_tests::personal;
use super::*;
use crate::orchestration::message::MessageKind;
use crate::store::orchestration::message_fixture::{Swarm, NOW};

fn open_notice(s: &Swarm, user: &str, kind: &str, params: &str) -> NotificationTarget {
    s.store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO notifications(id,user_id,organization_id,shape,source,kind,severity,dedupe_key,
               subject_kind,subject_id,params,item_count,version,occurred_at_ms,observed_at_ms)
             VALUES('n1',?1,'','alert','personal',?2,'action','n1','decision','d',?3,1,1,1,1)",
            rusqlite::params![user, kind, params],
        )
        .unwrap();
    s.store.resolve_notification_target(user, "n1").unwrap()
}

const ASK: &str = "personal.work.needs_answer";

fn chat(params: serde_json::Value) -> String {
    params.to_string()
}

#[test]
fn an_owned_notice_opens_its_chat_with_only_ids_that_still_belong() {
    let s = personal();
    let question = s
        .insert(&s.message(&s.a, &s.root, MessageKind::Question, "Which?", "q1"))
        .message_id;
    let revision = s
        .insert(&s.message(&s.a, &s.root, MessageKind::Result, "Done", "r1"))
        .run_seq;
    let result = format!("worker-a:1:{revision}");
    let target = open_notice(
        &s,
        "user-1",
        ASK,
        &chat(serde_json::json!({
            "chatId": "thread-1", "workId": "worker-a", "decisionId": question,
            "resultId": result,
        })),
    );
    assert_eq!(
        target,
        NotificationTarget::PersonalChat {
            chat_id: "thread-1".into(),
            conversation_id: "conversation-1".into(),
            work_id: Some("worker-a".into()),
            decision_id: Some(question),
            result_id: Some(result),
        }
    );
    let json = serde_json::to_value(&target).unwrap();
    assert_eq!(json["kind"], "personal_chat");
    assert_eq!(json["chatId"], "thread-1");
    assert_eq!(json["conversationId"], "conversation-1");
}

#[test]
fn missing_narrow_ids_fall_back_to_the_chat_and_never_to_loops() {
    let s = personal();
    let target = open_notice(
        &s,
        "user-1",
        ASK,
        &chat(serde_json::json!({
            "chatId": "thread-1", "workId": "gone", "decisionId": "gone", "resultId": "gone:1:1",
        })),
    );
    assert_eq!(
        target,
        NotificationTarget::PersonalChat {
            chat_id: "thread-1".into(),
            conversation_id: "conversation-1".into(),
            work_id: None,
            decision_id: None,
            result_id: None,
        }
    );
}

#[test]
fn a_missing_chat_opens_tasks_with_a_safe_notice() {
    let s = personal();
    s.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET deleted_at=?1 WHERE id='thread-1'",
            [NOW],
        )
        .unwrap();
    let target = open_notice(
        &s,
        "user-1",
        ASK,
        &chat(serde_json::json!({"chatId": "thread-1"})),
    );
    assert_eq!(
        target,
        NotificationTarget::PersonalIndex {
            notice: Some("That task is no longer available.")
        }
    );
}

#[test]
fn another_accounts_notice_reveals_nothing_and_a_foreign_chat_is_refused() {
    let s = personal();
    s.store
        .lock_connection()
        .unwrap()
        .execute("INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-2','b@example.test',1,1)", [])
        .unwrap();
    let params = chat(serde_json::json!({"chatId": "thread-1", "workId": "worker-a"}));
    // user-2 holds neither the notice id nor the chat.
    assert_eq!(
        open_notice(&s, "user-1", ASK, &params),
        NotificationTarget::PersonalChat {
            chat_id: "thread-1".into(),
            conversation_id: "conversation-1".into(),
            work_id: Some("worker-a".into()),
            decision_id: None,
            result_id: None,
        }
    );
    let foreign = s.store.resolve_notification_target("user-2", "n1").unwrap();
    assert_eq!(foreign, NotificationTarget::neutral());
    // A notice that names a chat its owner does not have is a missing task.
    s.store
        .lock_connection()
        .unwrap()
        .execute("UPDATE notifications SET user_id='user-2'", [])
        .unwrap();
    assert!(matches!(
        s.store.resolve_notification_target("user-2", "n1").unwrap(),
        NotificationTarget::PersonalIndex { notice: Some(_) }
    ));
}

#[test]
fn an_archived_chat_stays_readable_and_a_project_thread_is_never_a_personal_target() {
    let s = personal();
    s.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at=5 WHERE id='conversation-1'",
            [],
        )
        .unwrap();
    assert!(matches!(
        open_notice(
            &s,
            "user-1",
            ASK,
            &chat(serde_json::json!({"chatId": "thread-1"}))
        ),
        NotificationTarget::PersonalChat { .. }
    ));
    s.store
        .lock_connection()
        .unwrap()
        .execute("UPDATE threads SET kind='repository',repository_id='repo-1',branch='main' WHERE id='thread-1'", [])
        .unwrap();
    assert!(matches!(
        s.store.resolve_notification_target("user-1", "n1").unwrap(),
        NotificationTarget::PersonalIndex { notice: Some(_) }
    ));
}

#[test]
fn a_result_id_survives_only_for_the_current_generation_and_latest_reported_result() {
    let s = personal();
    let revision = s
        .insert(&s.message(&s.a, &s.root, MessageKind::Result, "Done", "r1"))
        .run_seq;
    let open = |result: &str| {
        s.store
            .lock_connection()
            .unwrap()
            .execute("DELETE FROM notifications", [])
            .unwrap();
        match open_notice(
            &s,
            "user-1",
            "personal.work.ready",
            &chat(serde_json::json!({
                "chatId": "thread-1", "workId": "worker-a", "resultId": result,
            })),
        ) {
            NotificationTarget::PersonalChat {
                work_id, result_id, ..
            } => (work_id, result_id),
            other => panic!("{other:?}"),
        }
    };
    let good = format!("worker-a:1:{revision}");
    assert_eq!(open(&good), (Some("worker-a".into()), Some(good)));
    for bad in [
        format!("worker-a:2:{revision}"),
        format!("worker-a:1:{}", revision + 1),
        format!("worker-b:1:{revision}"),
        format!("worker-a:x:{revision}"),
        "worker-a:1".to_string(),
        "garbage".to_string(),
    ] {
        assert_eq!(open(&bad), (Some("worker-a".into()), None), "{bad}");
    }
}
