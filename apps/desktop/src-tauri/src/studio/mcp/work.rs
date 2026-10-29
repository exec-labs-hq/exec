//! A durable receipt follows the existing retained async owner, including paid jobs.
use super::authority_call::Recheck;
use crate::daemon_supervisor::DaemonSupervisor;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use std::{
    future::Future,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

pub(in crate::studio) struct Receipt {
    daemon: Arc<DaemonSupervisor>,
    id: String,
    uncertain: AtomicBool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Retained {
    receipt_id: Option<String>,
}
impl Receipt {
    pub(super) fn acquire(
        daemon: Arc<DaemonSupervisor>,
        call_id: &str,
    ) -> Result<Option<Arc<Self>>, ServiceError> {
        let value = daemon.retain_mcp_work(call_id.to_owned())?;
        let retained: Retained =
            serde_json::from_value(value).map_err(|_| ServiceError::internal())?;
        Ok(retained.receipt_id.map(|id| {
            Arc::new(Self {
                daemon,
                id,
                uncertain: AtomicBool::new(false),
            })
        }))
    }
}
impl Drop for Receipt {
    fn drop(&mut self) {
        if self.uncertain.load(Ordering::Acquire) {
            return;
        }
        let (daemon, id) = (self.daemon.clone(), self.id.clone());
        // Dropping a physical owner never blocks an OS callback or a runtime worker. A failed
        // completion leaves the durable receipt unresolved, so the run cannot claim settlement.
        tauri::async_runtime::spawn_blocking(move || {
            let _ = daemon.finish_mcp_work(id);
        });
    }
}

tokio::task_local! { static OWNER: Option<Arc<Receipt>>; }
pub(in crate::studio) async fn scope<T>(
    receipt: Option<Arc<Receipt>>,
    work: impl Future<Output = T>,
) -> T {
    OWNER.scope(receipt, work).await
}
pub(super) fn retain(recheck: Recheck) -> Recheck {
    let receipt = OWNER.try_with(Clone::clone).ok().flatten();
    Arc::new(move |deadline| {
        let (receipt, future) = (receipt.clone(), recheck(deadline));
        Box::pin(async move {
            let _receipt = receipt;
            future.await
        })
    })
}

pub(in crate::studio) fn current() -> Option<Arc<Receipt>> {
    OWNER.try_with(Clone::clone).ok().flatten()
}

/// An unconfirmed host reply does not prove its process stopped. Retain the receipt through
/// its bounded exit wait; uncertainty deliberately prevents the cleanup completion message.
pub(in crate::studio) fn await_host_exit(
    receipt: Arc<Receipt>,
    connection: Arc<crate::studio::host::Connection>,
) {
    tauri::async_runtime::spawn(async move {
        if !connection
            .wait_for_exit(std::time::Duration::from_secs(5))
            .await
        {
            receipt.uncertain.store(true, Ordering::Release);
        }
    });
}
