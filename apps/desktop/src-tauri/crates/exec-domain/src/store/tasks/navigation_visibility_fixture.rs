use super::*;
use crate::store::ledger::{AppendItem, ContentOrigin, ItemKind, ItemSource};
use crate::store::orchestration::{ControlRun, ControlRunRequest};

pub(super) struct Fixture {
    pub store: Store,
    pub scopes: Vec<(String, String, String)>,
}
fn child(store: &Store, scope: &str, id: &str, control: &ControlRun) {
    conversation(store, scope, id, None, 30);
    let worker = format!("worker-{id}");
    let path = format!("/root/{id}");
    let db = store.lock_connection().unwrap();
    db.execute("INSERT INTO orchestration_workers(id,run_id,parent_worker_id,role,role_id,role_name,planner,
        mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms,name,path)
        VALUES(?1,?2,?3,'worker','role','Role',0,'read_only','Child','Work','active',1,1,1,?4,?5)",
        params![worker,control.run_id,control.worker_id,id,path]).unwrap();
    db.execute("INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,
        harness_id,child_conversation_id,state,may_have_mutated,started_at_ms)
        VALUES(?1,1,0,'managed','codex',?2,'running',0,1)",params![worker,id]).unwrap();
}
fn control(store: &Store, scope: &str, id: &str) -> ControlRun {
    store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: scope,
            conversation_id: id,
            objective: "Personal work",
            now_ms: 1,
        })
        .unwrap()
}
pub(super) fn fixture() -> Fixture {
    let store = store();
    let legacy = thread("Tasks", 1);
    store.insert_plain_task_thread("user-1", &legacy).unwrap();
    conversation(&store, &legacy.id, "legacy-old", None, 5);
    conversation(&store, &legacy.id, "legacy-new", None, 10);
    let first = personal(&store, "personal-a", 2);
    let second = personal(&store, "personal-b", 3);
    let a = control(&store, &first.id, "personal-a");
    let b = control(&store, &second.id, "personal-b");
    child(&store, &first.id, "child-a", &a);
    child(&store, &second.id, "child-b", &b);
    // Imported legacy workers must be hidden by their attribution too.
    child(&store, &legacy.id, "legacy-child", &a);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET state='idle',binding_state='active'",
            [],
        )
        .unwrap();
    Fixture {
        store,
        scopes: vec![
            (legacy.id, "legacy-new".into(), "legacy-child".into()),
            (first.id, "personal-a".into(), "child-a".into()),
            (second.id, "personal-b".into(), "child-b".into()),
        ],
    }
}
pub(super) fn activity(store: &Store, child: &str) {
    store
        .append_item(AppendItem {
            id: child,
            conversation_id: child,
            user_id: "user-1",
            source: ItemSource::Harness,
            kind: ItemKind::Activity,
            native_event_id: Some(child),
            turn_id: None,
            parent_item_id: None,
            content_origin: ContentOrigin::SystemGenerated,
            rights_basis: "exec_generated",
            text_content: Some("Working"),
            payload_json: None,
            now: 50,
        })
        .unwrap();
}
pub(super) fn archive_rows(f: &Fixture) {
    f.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE orchestration_worker_attempts SET state='stopped',ended_at_ms=80;
         UPDATE orchestration_workers SET state='stopped';
         UPDATE runs SET phase='settled',outcome='stopped',ended_at_ms=80;
         UPDATE conversations SET archived_at=90,state='closed';",
        )
        .unwrap();
}

pub(super) fn project_fixture() -> Fixture {
    let store = crate::store::tests::store_with_conversation();
    let root = control(&store, "thread-1", "conversation-1");
    child(&store, "thread-1", "project-child", &root);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET state='idle',binding_state='active'",
            [],
        )
        .unwrap();
    Fixture {
        store,
        scopes: vec![(
            "thread-1".into(),
            "conversation-1".into(),
            "project-child".into(),
        )],
    }
}
