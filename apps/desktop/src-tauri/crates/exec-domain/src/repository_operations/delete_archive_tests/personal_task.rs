//! Permanent personal deletion owns its exclusive thread and delegated history.
use super::*;
use crate::operation::OperationManager;
use crate::repository_operations::archive_test_support::Supervisor;

#[tokio::test]
async fn personal_archive_deletion_removes_owned_run_children_and_scope_without_legacy_reuse() {
    use crate::store::orchestration::ControlRunRequest;
    let f = Fixture::new(false);
    let scope = f.private.work_scopes.join("thread-1");
    std::fs::create_dir_all(&scope).unwrap();
    std::fs::write(scope.join("personal.txt"), "personal work").unwrap();
    let drafts = f.private.root.join("work_drafts/thread-1/canvases/draft");
    let sibling = f
        .private
        .root
        .join("work_drafts/other-thread/canvases/draft");
    for folder in [&drafts, &sibling] {
        std::fs::create_dir_all(folder).unwrap();
        std::fs::write(folder.join("canvas.json"), "{}").unwrap();
    }
    let child = f.private.conversations.join("personal-worker");
    std::fs::create_dir_all(&child).unwrap();
    std::fs::write(child.join("worker.txt"), "worker history").unwrap();
    {
        let db = f.store.lock_connection().unwrap();
        db.execute("UPDATE threads SET kind='task',repository_id=NULL,branch='',state='active',worktree_path=?1 WHERE id='thread-1'", [scope.to_string_lossy()]).unwrap();
        db.execute_batch("UPDATE conversations SET purpose='personal' WHERE id='conversation-1';
        INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
        VALUES('personal-worker','thread-1','user-1','Worker','codex',1,1);
        INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
        VALUES('keep-task-thread',NULL,'user-1','Other task',1,9999999999,1,'','/tmp/keep-task','task');
        INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
        VALUES('keep-task','keep-task-thread','user-1','Other task','codex',1,1);").unwrap();
    }
    let root = f
        .store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Personal work",
            now_ms: 1000,
        })
        .unwrap();
    f.store.lock_connection().unwrap().execute("INSERT INTO orchestration_workers(
        id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,
        created_at_ms,updated_at_ms,parent_worker_id,role,name,path)
        VALUES('personal-worker-node',?1,'builtin_investigator','Investigator',0,'read_only','Worker','Inspect','stopped',1,
        1,1,?2,'worker','worker','/root/worker')",rusqlite::params![root.run_id,root.worker_id]).unwrap();
    f.store.lock_connection().unwrap().execute_batch("INSERT INTO orchestration_worker_attempts(
        worker_id,generation,candidate_position,interface_mode,harness_id,child_conversation_id,state,may_have_mutated,ended_at_ms)
        VALUES('personal-worker-node',1,0,'managed','codex','personal-worker','stopped',0,1000);").unwrap();
    f.store
        .prepare_personal_task_archive("user-1", "conversation-1", 2000)
        .unwrap();
    for operation in f.store.pending_stop_operations().unwrap() {
        for target in operation.targets {
            f.store
                .settle_confirmed_worker_stop(&target.worker_id, target.generation, 2001)
                .unwrap();
        }
        assert!(f
            .store
            .complete_stop_operation(&operation.operation_id, 2002)
            .unwrap());
    }
    f.store
        .archive_task_conversation("user-1", "conversation-1", 3)
        .unwrap();
    let operations = Arc::new(OperationManager::default());
    let accepted = super::super::delete_task_archive::start_delete_archived_task(
        operations.clone(),
        Arc::new(Supervisor),
        f.private.clone(),
        f.store.clone(),
        "user-1".into(),
        "conversation-1".into(),
    )
    .await
    .unwrap();
    let result = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            let snapshot = operations.get(&accepted.id).unwrap().unwrap();
            if snapshot.state.is_terminal() {
                return snapshot;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        result.state,
        OperationState::Succeeded,
        "{:?}",
        result.terminal_error
    );
    assert!(
        !f.private.root.join("work_drafts/thread-1").exists(),
        "unsaved Canvas drafts go with the chat's folder"
    );
    assert!(sibling.exists(), "another chat's drafts are untouched");
    let db = f.store.lock_connection().unwrap();
    let leftovers: i64 = db
        .query_row(
            "SELECT
        (SELECT COUNT(*) FROM threads WHERE id='thread-1')+
        (SELECT COUNT(*) FROM conversations WHERE thread_id='thread-1')+
        (SELECT COUNT(*) FROM runs WHERE thread_id='thread-1')+
        (SELECT COUNT(*) FROM orchestration_workers WHERE run_id=?1)",
            [root.run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        leftovers, 0,
        "permanent personal deletion must remove its exclusive native scope"
    );
    assert!(db
        .prepare("PRAGMA foreign_key_check")
        .unwrap()
        .query([])
        .unwrap()
        .next()
        .unwrap()
        .is_none());
    drop(db);
    assert!(!scope.exists(), "personal execution folder must be removed");
    assert!(
        !child.exists(),
        "delegated worker private history must be removed"
    );
    assert!(f.repository.join("keep.txt").exists());
    assert!(f
        .store
        .thread("user-1", "keep-task-thread")
        .unwrap()
        .is_some());
}

#[test]
fn personal_archive_deletion_refuses_a_stale_marker_while_its_worker_is_live() {
    let f = Fixture::new(false);
    f.store.lock_connection().unwrap().execute_batch("UPDATE threads SET kind='task',repository_id=NULL,branch='',state='active' WHERE id='thread-1';
        UPDATE conversations SET purpose='personal' WHERE id='conversation-1';").unwrap();
    f.store
        .ensure_control_run(crate::store::orchestration::ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Work",
            now_ms: 1000,
        })
        .unwrap();
    f.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE conversations SET archived_at=3,state='closed' WHERE id='conversation-1';",
        )
        .unwrap();
    assert!(
        f.store
            .purge_archived_task_with_cleanup("user-1", "conversation-1", true, |_| Ok(()))
            .is_err(),
        "purge must recheck native quiescence inside its transaction"
    );
    assert!(f.private.conversations.join("conversation-1").exists());
}

#[test]
fn personal_archive_deletion_refuses_unrelated_conversation_in_its_exclusive_thread() {
    let f = super::task::fixture();
    f.store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE conversations SET purpose='personal' WHERE id='conversation-1';")
        .unwrap();
    assert!(
        f.store
            .purge_archived_task_with_cleanup("user-1", "conversation-1", true, |_| Ok(()))
            .is_err(),
        "personal purge must not adopt unrelated legacy history"
    );
    assert!(f
        .store
        .conversation_binding("user-1", "other-task")
        .unwrap()
        .is_some());
}

#[cfg(unix)]
#[test]
fn personal_archive_deletion_refuses_linked_or_mismatched_private_scope() {
    let f = Fixture::new(false);
    let scope = f.private.work_scopes.join("thread-1");
    std::fs::create_dir_all(&f.private.work_scopes).unwrap();
    f.store.lock_connection().unwrap().execute("UPDATE threads SET kind='task',repository_id=NULL,branch='',state='active',worktree_path=?1 WHERE id='thread-1'",[scope.to_string_lossy()]).unwrap();
    let mut thread = f.store.thread("user-1", "thread-1").unwrap().unwrap();
    std::os::unix::fs::symlink(&f.repository, &scope).unwrap();
    assert!(
        super::super::delete_archive_files::owned_personal_scope_path(&f.private, &thread).is_err()
    );
    thread.worktree_path = f.repository.to_string_lossy().into_owned();
    assert!(
        super::super::delete_archive_files::owned_personal_scope_path(&f.private, &thread).is_err()
    );
    assert!(f.repository.join("keep.txt").exists());
}
