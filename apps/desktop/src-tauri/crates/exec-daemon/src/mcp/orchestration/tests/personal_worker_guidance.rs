//! Personal question routing reaches the real initialize selector and native message ledger.
use std::time::{Duration, Instant};

use exec_mcp_hub::{OrchestrationAccess, Principal, Provider, ToolCall};
use serde_json::json;

use super::super::instructions;
use super::support::{fixture, scope, Fixture};

const ROUTE: &str = "orchestration_send to=\"parent\" kind=\"question\" text=\"...\"";

fn personal() -> Fixture {
    let f = fixture();
    f.store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('other','other@example.test',1,1);
         UPDATE threads SET kind='task',repository_id=NULL,branch='' WHERE id='thread-1';
         UPDATE runs SET repository_id=NULL WHERE thread_id='thread-1';
         UPDATE conversations SET purpose='personal' WHERE id='conv-root';",
    ).unwrap();
    f
}

fn guidance(f: &Fixture, user: &str, access: OrchestrationAccess) -> String {
    let mut principal = scope("conv-a", access);
    principal.user_id = user.into();
    f.provider
        .instructions_for(&Principal::Conversation(principal))
        .unwrap()
}

fn ordinary(access: OrchestrationAccess) -> String {
    if access == OrchestrationAccess::Member {
        instructions::MEMBER.into()
    } else {
        format!("{}\n{}", instructions::MEMBER, instructions::DELEGATE)
    }
}

#[test]
fn personal_member_and_child_lead_receive_exact_native_question_route_within_budget() {
    let f = personal();
    for access in [OrchestrationAccess::Member, OrchestrationAccess::Delegate] {
        let text = guidance(&f, "user-1", access);
        assert!(text.contains(ROUTE), "{text}");
        assert!(text.contains("Do not use provider ask-user tools"));
        assert!(text.contains("end your turn") && text.contains("canonical human answer"));
        assert!(text.len() < 1200, "{}", text.len());
        let tools = f.provider.catalog();
        for token in text
            .split_whitespace()
            .map(|word| word.trim_matches(|c: char| !c.is_alphanumeric() && c != '_'))
        {
            if token.starts_with("orchestration_") {
                assert!(tools.iter().any(|tool| tool.name == token), "{token}");
            }
        }
    }
}

#[test]
fn personal_root_and_ordinary_project_guidance_are_unchanged() {
    let f = fixture();
    for access in [OrchestrationAccess::Member, OrchestrationAccess::Delegate] {
        assert_eq!(guidance(&f, "user-1", access), ordinary(access));
    }
    let f = personal();
    let root = f
        .provider
        .instructions_for(&Principal::Conversation(scope(
            "conv-root",
            OrchestrationAccess::Delegate,
        )))
        .unwrap();
    assert_eq!(root, instructions::PERSONAL);
    assert_eq!(root.len(), 1191);
}

#[test]
fn legacy_foreign_stale_closed_and_unowned_relationships_never_receive_personal_worker_guidance() {
    for change in [
        "UPDATE conversations SET purpose=NULL WHERE id='conv-root'",
        "UPDATE orchestration_workers SET current_generation=2 WHERE id='worker-a'",
        "UPDATE conversations SET archived_at=2 WHERE id='conv-root'",
        "UPDATE conversations SET deleted_at=2 WHERE id='conv-a'",
        "UPDATE orchestration_worker_attempts SET state='stopped',ended_at_ms=2 WHERE worker_id='worker-a'",
        "UPDATE threads SET state='archived' WHERE id='thread-1'",
        "UPDATE conversations SET user_id='other' WHERE id='conv-root'",
    ] {
        let f = personal();
        f.store.lock_connection().unwrap().execute_batch(change).unwrap();
        for access in [OrchestrationAccess::Member, OrchestrationAccess::Delegate] {
            assert_eq!(guidance(&f, "user-1", access), ordinary(access), "{change}");
        }
    }
    let f = personal();
    assert_eq!(
        guidance(&f, "other", OrchestrationAccess::Member),
        instructions::MEMBER
    );
}

#[test]
fn illustrated_question_call_records_one_native_parent_question_with_a_stable_replay() {
    let f = personal();
    let text = guidance(&f, "user-1", OrchestrationAccess::Member);
    assert!(text.contains(ROUTE), "{text}");
    let arguments = json!({"to":"parent","kind":"question","text":"Which audience should I use?","key":"audience-question"});
    let call = |id: &str| {
        f.provider
            .call(ToolCall {
                call_id: id.into(),
                session: "fixture".into(),
                tool: "orchestration_send".into(),
                principal: Principal::Conversation(scope("conv-a", OrchestrationAccess::Member)),
                arguments: arguments.clone(),
                deadline: Instant::now() + Duration::from_secs(10),
            })
            .unwrap()
            .value
    };
    let first = call("question-1");
    let retry = call("question-retry");
    assert_eq!(first["messageId"], retry["messageId"]);
    let stored: (String, String, i64) = f.store.lock_connection().unwrap().query_row(
        "SELECT message.kind, message.to_worker_id, COUNT(*) FROM orchestration_messages message
         WHERE message.kind='question' AND message.from_worker_id='worker-a'",
        [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).unwrap();
    let parent: String = f
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT parent_worker_id FROM orchestration_workers WHERE id='worker-a'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored, ("question".into(), parent, 1));
}
