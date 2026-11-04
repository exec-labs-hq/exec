//! A personal stop sweep cannot own thread WRITE while waiting for attachment.
use super::super::super::{
    executor_managed::{ManagedExecutor, ManagedLaunchRequest},
    executor_select::{ExecutorError, SwarmExecutors},
    OrchestrationEngine,
};
use super::fixture::Fixture;
use exec_domain::harness_host::runtime::{close_conversation_for_archive, HarnessHostRuntime};
use exec_domain::tasks::archive_task_conversation_for_user;
use std::sync::{Arc, Mutex};
use std::time::Duration;

struct NativeClose {
    host: Arc<HarnessHostRuntime>,
    handle: tokio::runtime::Handle,
    entered: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
}

impl ManagedExecutor for NativeClose {
    fn create_session(&self, _: &ManagedLaunchRequest, _: i64) -> Result<String, ExecutorError> {
        panic!("archive cannot create a worker");
    }

    fn deliver_prompt(&self, _: &str, _: &str, _: i64) -> Result<(), ExecutorError> {
        panic!("archive cannot deliver a prompt");
    }

    fn is_quiescent(&self, cid: &str) -> Result<bool, ExecutorError> {
        Ok(!self
            .host
            .current_session_ids("user-1")
            .unwrap()
            .contains(&cid.to_owned()))
    }

    fn stop_session(&self, cid: &str, _: bool) -> Result<(), ExecutorError> {
        if let Some(entered) = self.entered.lock().unwrap().take() {
            let _ = entered.send(());
        }
        self.handle
            .block_on(close_conversation_for_archive(
                self.host.clone(),
                "user-1".into(),
                cid.into(),
            ))
            .map(|_| ())
            .map_err(|error| ExecutorError::non_retryable("native_close", error.message))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_archive_live_stop_allows_attachment_owner_to_finish_thread_read() {
    let f = Fixture::new("personal");
    {
        let db = f.h.store.lock_connection().unwrap();
        db.execute("UPDATE orchestration_workers SET state='active',turn_phase='running',children_closed_at_ms=NULL WHERE id=?1", [&f.worker]).unwrap();
        db.execute("UPDATE orchestration_worker_attempts SET state='running',ended_at_ms=NULL,failure_code=NULL WHERE worker_id=?1", [&f.worker]).unwrap();
    }
    f.attach_for_live_stop().await;
    let held = f
        .host
        .admit_conversation_attachment("user-1", &f.child)
        .await
        .unwrap();
    let (entered, waiting) = tokio::sync::oneshot::channel();
    let managed = Arc::new(NativeClose {
        host: f.host.clone(),
        handle: tokio::runtime::Handle::current(),
        entered: Mutex::new(Some(entered)),
    });
    let engine = OrchestrationEngine::new(
        f.h.store.clone(),
        f.h.service.clone(),
        SwarmExecutors::new(managed, f.h.terminal.clone()),
        None,
    );
    let supervisor = f.supervisor_with_engine(engine);
    let (store, root) = (f.h.store.clone(), f.h.root_conv.clone());
    let archive = tokio::spawn(async move {
        archive_task_conversation_for_user(&supervisor, store, "user-1".into(), root).await
    });
    tokio::time::timeout(Duration::from_secs(5), waiting)
        .await
        .unwrap()
        .unwrap();
    let read = tokio::time::timeout(
        Duration::from_millis(200),
        f.host.admit_thread_execution("user-1", "thread-1"),
    )
    .await;
    let admitted = read.is_ok();
    drop(read);
    assert!(f
        .h
        .store
        .archived_task_scope("user-1", &f.h.root_conv)
        .unwrap()
        .is_none());
    drop(held);
    let outcome = tokio::time::timeout(Duration::from_secs(5), archive)
        .await
        .unwrap()
        .unwrap();
    assert!(
        admitted,
        "live close must not hold WRITE while the attachment owner needs READ"
    );
    outcome.unwrap();
    assert_eq!(f.state(&f.child), "closed");
    assert_eq!(f.state(&f.h.root_conv), "closed");
    assert!(f.host.current_session_ids("user-1").unwrap().is_empty());
    assert_eq!(f.truth().0, "stopped");
    assert!(f
        .h
        .store
        .archived_task_scope("user-1", &f.h.root_conv)
        .unwrap()
        .is_some());
}
