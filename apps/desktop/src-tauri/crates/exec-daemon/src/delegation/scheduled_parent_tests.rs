use std::path::Path;

use exec_domain::VerifiedPrincipal;

use super::DelegationAuthority;

#[test]
fn an_organizationless_goal_parent_can_delegate_a_real_worker() {
    let authority = DelegationAuthority::new(Path::new("/tmp/execd.sock"), None);
    let store = exec_domain::store::test_support::store_with_conversation();
    let principal = VerifiedPrincipal {
        user_id: "user-1".to_string(),
        organization_id: None,
        organization_role: None,
    };
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO conversations(
               id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at
             ) VALUES('scheduled-parent','thread-1','user-1','Scheduled parent','codex','generated','ready',1,1)",
            [],
        )
        .unwrap();
    store
        .ensure_control_run(exec_domain::store::orchestration::ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "scheduled-parent",
            objective: "Inspect the repository.",
            now_ms: 1,
        })
        .unwrap();
    let environment = authority
        .issue_root(
            principal.clone(),
            "thread-1".to_string(),
            "scheduled-parent".to_string(),
        )
        .unwrap();
    let actor = authority.authenticate(&environment.capability, 0).unwrap();

    let command = authority
        .authorize(
            &actor,
            &principal,
            &store,
            "orchestration_start_worker",
            serde_json::json!({ "role_id": "planner", "task": "Inspect the repository." }),
            0,
        )
        .unwrap();

    assert!(actor.root);
    assert!(actor.may_delegate);
    assert_eq!(
        command.payload["parent_conversation_id"],
        "scheduled-parent"
    );
    assert_eq!(command.payload["thread_id"], "thread-1");
}
