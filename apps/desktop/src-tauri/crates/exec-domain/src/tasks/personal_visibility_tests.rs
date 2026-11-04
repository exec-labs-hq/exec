//! The coordinator stays visible when its durable control root is allocated.

use super::*;
use crate::orchestration::types::OrchestrationAccess;
use crate::store::mcp_capabilities::CapabilityGrant;
use crate::store::orchestration::ControlRunRequest;

#[test]
fn personal_coordinator_stays_visible_before_after_grant_and_in_archive_while_child_stays_hidden() {
    let (_temp, service, store) = setup();
    let thread = Uuid::new_v4().to_string();
    service
        .create_personal_conversation(&store, binding("parent-chat", &thread, "user-1"))
        .unwrap();
    let ids = |archived| {
        let page = if archived {
            store.archived_tasks_page_all("user-1", None, 10)
        } else {
            store.tasks_page_all("user-1", None, 10)
        }
        .unwrap();
        page.tasks
            .into_iter()
            .map(|task| task.conversation_id)
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(false), vec!["parent-chat"]);
    let control = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: &thread,
            conversation_id: "parent-chat",
            objective: "Personal work",
            now_ms: 10,
        })
        .unwrap();
    assert_eq!(
        ids(false),
        vec!["parent-chat"],
        "root bookkeeping must not hide the coordinator"
    );
    store
        .issue_conversation_capability(
            "user-1",
            &thread,
            "parent-chat",
            &CapabilityGrant {
                run_id: Some(control.run_id),
                orchestration: OrchestrationAccess::Delegate,
                deadline_at_ms: 1000,
            },
            10,
        )
        .unwrap();
    assert_eq!(ids(false), vec!["parent-chat"]);
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
           SELECT 'child-chat',thread_id,user_id,'Child','codex','generated',5,5
             FROM conversations WHERE id='parent-chat';
         INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,
           current_generation,created_at_ms,updated_at_ms,parent_worker_id,role,name,path)
           SELECT 'child-worker',run_id,'builtin_investigator','Investigator',0,'read_only','Child','Look','active',
             1,5,5,id,'worker','child','/root/child' FROM orchestration_workers
             WHERE parent_worker_id IS NULL AND run_id=(SELECT id FROM runs WHERE parent_conversation_id='parent-chat');
         INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,
           child_conversation_id,state,may_have_mutated,started_at_ms)
           VALUES('child-worker',1,0,'managed','codex','child-chat','running',0,5);",
    ).unwrap();
    assert_eq!(
        ids(false),
        vec!["parent-chat"],
        "actual delegated children stay hidden"
    );
    // No native process exists in this visibility fixture. Model its confirmed stop.
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE orchestration_worker_attempts SET state='stopped',ended_at_ms=19;
         UPDATE orchestration_workers SET state='stopped';
         UPDATE runs SET phase='settled',outcome='stopped',ended_at_ms=19;",
        )
        .unwrap();
    store
        .archive_task_conversation("user-1", "parent-chat", 20)
        .unwrap();
    assert!(store
        .archive_task_conversation("user-1", "child-chat", 20)
        .is_err());
    // Imported historic worker archives remain hidden too.
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at=20,state='closed' WHERE id='child-chat'",
            [],
        )
        .unwrap();
    assert!(ids(false).is_empty());
    assert_eq!(ids(true), vec!["parent-chat"]);
}
