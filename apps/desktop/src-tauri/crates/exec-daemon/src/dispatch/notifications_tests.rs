//! The inbox for a person's own Loops: visible with or without a workspace,
//! and resolved to a screen only for the account that owns the notice.

use exec_domain::VerifiedPrincipal;
use serde_json::json;
use tempfile::tempdir;

use super::dispatch;
use crate::dispatch::RequestContext;

fn context(user: &str, organization: Option<&str>) -> RequestContext {
    RequestContext {
        principal: VerifiedPrincipal {
            user_id: user.to_string(),
            organization_id: organization.map(str::to_string),
            organization_role: None,
        },
        subscriber_id: "test".to_string(),
        control: None,
    }
}

fn seeded() -> (crate::boot::Daemon, tempfile::TempDir) {
    let root = tempdir().unwrap();
    let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1),('user-2','b@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
               VALUES('loop-1','user-1','','repo-1','nightly','Nightly','Keep CI green',1,1);
             INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,phase,
                              brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id)
               VALUES('run-1','loop-1',1,'user-1','','repo-1',1,'manual','running','b',60,1,1,1,'run-1');
             INSERT INTO notifications(id,user_id,organization_id,shape,source,kind,severity,dedupe_key,subject_kind,
                                       subject_id,params,item_count,version,occurred_at_ms,observed_at_ms)
               VALUES('notice-1','user-1','','alert','loops','loops.run.blocked','action','k','run','run-1',
                      '{\"loopId\":\"loop-1\"}',1,1,1,1);",
        )
        .unwrap();
    (daemon, root)
}

#[test]
fn a_person_with_no_workspace_still_sees_their_loop_notices() {
    let (daemon, _root) = seeded();
    for organization in [None, Some("org-1")] {
        let rows = dispatch(
            &daemon.services,
            &context("user-1", organization),
            "exec_list_notifications",
            json!({ "filter": "all" }),
        )
        .unwrap();
        assert_eq!(rows.as_array().map(Vec::len), Some(1), "{organization:?}");
    }
    let other = dispatch(
        &daemon.services,
        &context("user-2", None),
        "exec_list_notifications",
        json!({ "filter": "all" }),
    )
    .unwrap();
    assert_eq!(
        other.as_array().map(Vec::len),
        Some(0),
        "never another account's"
    );
}

#[test]
fn opening_a_notice_resolves_to_its_run_page_for_its_owner_only() {
    let (daemon, _root) = seeded();
    let target = dispatch(
        &daemon.services,
        &context("user-1", Some("org-9")),
        "exec_resolve_notification_target",
        json!({ "notification_id": "notice-1" }),
    )
    .unwrap();
    assert_eq!(
        target,
        json!({"kind":"loop_run","loopId":"loop-1","runId":"run-1"}),
        "an active cloud workspace changes nothing"
    );
    let stranger = dispatch(
        &daemon.services,
        &context("user-2", None),
        "exec_resolve_notification_target",
        json!({ "notification_id": "notice-1" }),
    )
    .unwrap();
    assert_eq!(
        stranger,
        json!({"kind":"personal_index","notice":"That notice is no longer available."})
    );
}

#[test]
fn the_resolver_takes_only_an_id() {
    let (daemon, _root) = seeded();
    let refused = dispatch(
        &daemon.services,
        &context("user-1", None),
        "exec_resolve_notification_target",
        json!({ "notification_id": "notice-1", "user_id": "user-2" }),
    );
    assert!(refused.is_err());
}

#[test]
fn the_renderer_cannot_produce_personal_task_notices() {
    let (daemon, _root) = seeded();
    let result = dispatch(
        &daemon.services,
        &context("user-1", Some("org-1")),
        "exec_reconcile_notifications",
        json!({ "source": "personal", "open": [{
            "kind": "personal.work.needs_answer", "subjectId": "forged",
            "subjectKind": "decision", "params": {"chatId": "thread-1"},
        }] }),
    );
    assert!(result.is_err());
    let count: i64 = daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM notifications WHERE source='personal'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn a_personal_notice_resolves_to_its_owned_chat_conversation_even_when_archived() {
    let (daemon, _root) = seeded();
    daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO threads(id,repository_id,user_id,title,kind,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('chat-thread',NULL,'user-1','Chat','task',1,1,1,'','/tmp/chat-thread');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at,purpose,archived_at)
               VALUES('chat-conversation','chat-thread','user-1','Chat','codex','generated','closed',1,1,'personal',90);
             INSERT INTO notifications(id,user_id,organization_id,shape,source,kind,severity,dedupe_key,subject_kind,
                                       subject_id,params,item_count,version,occurred_at_ms,observed_at_ms)
               VALUES('notice-personal','user-1','','alert','personal','personal.work.needs_answer','action','p','decision','d',
                      '{\"chatId\":\"chat-thread\"}',1,1,1,1);",
        )
        .unwrap();
    let resolve = |user: &str| {
        dispatch(
            &daemon.services,
            &context(user, None),
            "exec_resolve_notification_target",
            json!({ "notification_id": "notice-personal" }),
        )
        .unwrap()
    };
    assert_eq!(
        resolve("user-1"),
        json!({"kind":"personal_chat","chatId":"chat-thread","conversationId":"chat-conversation"})
    );
    assert_eq!(resolve("user-2")["kind"], "personal_index");
}
