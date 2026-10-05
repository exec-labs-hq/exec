use super::*;
use crate::store::Store;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

struct Lease {
    store: Arc<Store>,
    committed: Arc<AtomicBool>,
}
impl Drop for Lease {
    fn drop(&mut self) {
        let committed = self
            .store
            .archived_task_scope("user-1", "conversation-1")
            .unwrap()
            .is_some();
        self.committed.store(committed, Ordering::SeqCst);
    }
}
impl TaskArchiveLease for Lease {}
struct Supervisor {
    store: Arc<Store>,
    committed: Arc<AtomicBool>,
}
impl TaskArchiveSupervisor for Supervisor {
    fn close_task_conversation<'a>(
        &'a self,
        _: &'a str,
        _: &'a str,
        _: &'a str,
    ) -> TaskArchiveCloseFuture<'a> {
        Box::pin(async move {
            let lease = Lease {
                store: self.store.clone(),
                committed: self.committed.clone(),
            };
            Ok(Box::new(lease) as Box<dyn TaskArchiveLease>)
        })
    }
}
#[tokio::test]
async fn task_archive_holds_admission_until_the_archive_is_durable() {
    let store = Arc::new(crate::store::tests::store_with_conversation());
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE threads SET kind='task',repository_id=NULL,branch='' WHERE id='thread-1';",
        )
        .unwrap();
    let committed = Arc::new(AtomicBool::new(false));
    let supervisor = Supervisor {
        store: store.clone(),
        committed: committed.clone(),
    };
    archive_task_conversation_for_user(
        &supervisor,
        store,
        "user-1".into(),
        "conversation-1".into(),
    )
    .await
    .unwrap();
    assert!(
        committed.load(Ordering::SeqCst),
        "admission must remain held until the archive commit"
    );
}
