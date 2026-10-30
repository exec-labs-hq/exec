//! A swarm worker's Canvas calls are routed to its isolated worktree and to no other (a child of `studio_tests`).
use std::fs;

use exec_domain::orchestration::types::OrchestrationAccess;
use exec_domain::store::mcp_capabilities::CapabilityGrant;
use exec_domain::store::orchestration::ControlRunRequest;
use exec_mcp_hub::{ConversationScope, Principal};
use serde_json::json;

use super::support::{lab, Lab, NATIVE};

/// A running worker `w_iso` in an isolated worktree, speaking from `conv-iso` with a live
/// capability. Returns the worktree's path and the principal its calls carry.
fn isolated_worker(lab: &Lab) -> (String, Principal) {
    let services = &lab.daemon.services;
    let worktree = services.visible_roots.worktrees.join(".rsi/run_1/w_iso");
    fs::create_dir_all(&worktree).unwrap();
    let worktree = worktree.canonicalize().unwrap();
    let store = &services.store;
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('conv-root','thread-1','user-1','Root','codex','generated',1,1),
                     ('conv-iso','thread-1','user-1','Iso','codex','generated',1,1);",
        )
        .unwrap();
    let control = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conv-root",
            objective: "Race.",
            now_ms: 1,
        })
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO orchestration_workers(
               id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,
               current_generation,created_at_ms,updated_at_ms,parent_worker_id,role,name,path,
               isolation,child_worktree_id,child_worktree_path
             ) VALUES('w_iso','{run}','r','R',0,'mutating','T','t','active',1,1,1,'{parent}','worker',
                      'iso','/root/iso','worktree','wt_w_iso','{path}');
             INSERT INTO orchestration_worker_attempts(
               worker_id,generation,candidate_position,interface_mode,harness_id,
               child_conversation_id,state,may_have_mutated,started_at_ms)
             VALUES('w_iso',1,0,'managed','codex','conv-iso','running',0,1);",
            run = control.run_id,
            parent = control.worker_id,
            path = worktree.display(),
        ))
        .unwrap();
    let now = services.now_ms();
    let secret = store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            "conv-iso",
            &CapabilityGrant {
                run_id: Some(control.run_id),
                orchestration: OrchestrationAccess::Member,
                deadline_at_ms: now + 3_600_000,
            },
            now,
        )
        .unwrap();
    let scope = store
        .verify_conversation_capability(&secret, now)
        .unwrap()
        .expect("a live capability");
    let principal = Principal::Conversation(ConversationScope {
        user_id: scope.user_id,
        thread_id: scope.thread_id,
        conversation_id: scope.conversation_id,
        run_id: scope.run_id,
        orchestration: exec_mcp_hub::OrchestrationAccess::Member,
        capability_id: scope.capability_id,
    });
    (worktree.to_string_lossy().into_owned(), principal)
}

#[test]
fn a_worker_is_authorized_for_its_own_worktree_and_cannot_name_the_chats() {
    let lab = lab();
    let (worktree, principal) = isolated_worker(&lab);
    let _call = lab.hold("iso", "canvas_read", principal, json!({"canvas": "cp_x"}));

    let own = lab
        .authorize(
            NATIVE,
            json!({"call_id": "iso", "canvas": "cp_x", "worktree": worktree}),
        )
        .unwrap();
    assert_eq!(own["worktree_path"], json!(worktree));
    assert_eq!(
        own["thread_id"], "thread-1",
        "it belongs to the chat that started it"
    );
    assert_eq!(own["roots"], json!([worktree]));

    let chat = lab.authorize(
        NATIVE,
        json!({"call_id": "iso", "canvas": "cp_x", "worktree": lab.worktree}),
    );
    assert!(chat.is_err(), "the chat's worktree is out of its reach");
}

#[test]
fn discovery_lists_the_workers_own_worktree_and_never_another_workers() {
    let lab = lab();
    let (worktree, principal) = isolated_worker(&lab);
    let _call = lab.hold("list", "canvas_list", principal, json!({}));
    let _chat = lab.hold("chat", "canvas_list", lab.principal.clone(), json!({}));

    let listed = lab.worktrees("list").unwrap();
    let paths: Vec<_> = listed["worktrees"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["worktree_path"].as_str().unwrap().to_string())
        .collect();

    assert_eq!(
        paths,
        std::slice::from_ref(&worktree),
        "and nothing else, not even the chat's"
    );
    let by_the_person = lab.worktrees("chat").unwrap();
    assert!(
        !by_the_person["worktrees"].to_string().contains(".rsi"),
        "another caller never sees a worker's isolated worktree"
    );
}
