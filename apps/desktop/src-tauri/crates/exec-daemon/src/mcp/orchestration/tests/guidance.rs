//! What an agent reads when it connects: the guidance follows who it is in the tree.

use exec_mcp_hub::{OrchestrationAccess, Principal, Provider};

use super::support::{fixture, scope};

fn guidance(
    f: &super::support::Fixture,
    conversation: &str,
    access: OrchestrationAccess,
) -> Option<String> {
    f.provider
        .instructions_for(&Principal::Conversation(scope(conversation, access)))
}

#[test]
fn guidance_follows_the_access_a_session_holds() {
    let f = fixture();
    let for_access = |access| guidance(&f, "conv-a", access);
    let member = for_access(OrchestrationAccess::Member).unwrap();
    let lead = for_access(OrchestrationAccess::Delegate).unwrap();
    assert!(
        lead.starts_with(&member),
        "a lead reads everything a member does"
    );
    assert!(lead.contains("orchestration_delegate") && !member.contains("orchestration_delegate"));
    assert_eq!(for_access(OrchestrationAccess::None), None);
    assert_eq!(for_access(OrchestrationAccess::Readback), None);
    assert_eq!(f.provider.instructions_for(&Principal::LocalUser), None);
}

/// `/root` is the chat a person opened and has no parent, so guidance that sends its
/// result to a parent only misleads it. A lead below it does have one.
#[test]
fn the_top_level_agent_is_never_told_to_report_to_a_parent() {
    let f = fixture();
    let delegate = OrchestrationAccess::Delegate;
    let top = guidance(&f, "conv-root", delegate).unwrap();
    let lead = guidance(&f, "conv-a", delegate).unwrap();
    assert!(
        top.contains("no parent") && !top.contains("to=parent"),
        "{top}"
    );
    assert!(
        top.contains("orchestration_delegate"),
        "it can still lead agents"
    );
    assert!(lead.contains("to=parent kind=result"), "{lead}");
}

#[test]
fn personal_root_guidance_keeps_the_chat_available_and_uses_only_real_tools() {
    let f = fixture();
    f.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE threads SET kind='task',repository_id=NULL,branch='' WHERE id='thread-1';
         UPDATE conversations SET purpose='personal' WHERE id='conv-root';",
        )
        .unwrap();
    let text = guidance(&f, "conv-root", OrchestrationAccess::Delegate).unwrap();
    assert!(text.contains("Keep the conversation available"));
    assert!(text.contains("swarm.enabled") && text.contains("work directly"));
    assert!(text.contains("explicit reports") && text.contains("resolved results"));
    assert!(text.contains("Tell workers to declare produced relative artifact paths"));
    assert!(text.contains("structured result artifacts"));
    assert!(text.contains("exec-personal-coordinator"));
    assert!(!text.contains("isolation=worktree") && !text.contains("to=parent"));
    assert!(text.len() <= 1200);
    let tools = f.provider.catalog();
    for word in text.split_whitespace() {
        let token = word.trim_matches(|c: char| !c.is_alphanumeric() && c != '_');
        if token.starts_with("orchestration_") {
            assert!(tools.iter().any(|tool| tool.name == token), "{token}");
        }
    }
    // The same Task thread's worker keeps ordinary child instructions.
    assert!(guidance(&f, "conv-a", OrchestrationAccess::Member)
        .unwrap()
        .contains("to=parent"));
}
