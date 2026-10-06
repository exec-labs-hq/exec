//! Daemon-owned adapter to the existing snapshot, receipt and restore workflow.

use std::sync::Arc;
use std::time::Duration;

use exec_domain::auth_session::{AccountError, AccountLease, AuthSessionPort};
use exec_domain::event_sink::EventSink;
use exec_domain::harness_host::runtime::{close_thread_sessions_for_archive, HarnessHostRuntime};
use exec_domain::operation::OperationState;
use exec_domain::paths::PrivateRoots;
use exec_domain::pty::PtyManager;
use exec_domain::reliability::ServiceError;
use exec_domain::repository_operations::{ArchiveAdmissionFuture, ArchiveLease, ArchiveSupervisor};
use exec_domain::store::loops::achieved_archive::AchievedArchive;
use exec_domain::store::Store;

use super::{ArchiveEffects, ArchiveOperation, ArchiveStartError};
use crate::operations::DaemonOperationRegistry;
use crate::services::Services;

pub(crate) struct DaemonArchive {
    accounts: Arc<dyn AuthSessionPort>,
    store: Arc<Store>,
    operations: Arc<DaemonOperationRegistry>,
    harness: Arc<HarnessHostRuntime>,
    events: Arc<dyn EventSink>,
    private_roots: PrivateRoots,
    ptys: Arc<PtyManager>,
    runtime: tokio::runtime::Handle,
}

impl DaemonArchive {
    pub(crate) fn from_services(services: &Services) -> Self {
        Self {
            accounts: services.accounts.clone(),
            store: services.store.clone(),
            operations: services.operations.clone(),
            harness: services.harness.clone(),
            events: services.events.clone(),
            private_roots: services.private_roots.clone(),
            ptys: services.ptys.clone(),
            runtime: services.runtime.clone(),
        }
    }
}

impl AuthSessionPort for DaemonArchive {
    fn current_account(&self) -> Result<Option<AccountLease>, AccountError> {
        self.accounts.current_account()
    }
}

impl ArchiveEffects for DaemonArchive {
    fn start(
        &self,
        task: &AchievedArchive,
        account: &AccountLease,
    ) -> Result<String, ArchiveStartError> {
        self.accounts
            .validate(account)
            .map_err(|_| ArchiveStartError::Authority)?;
        let operation = exec_domain::repository_operations::start_archive_worktree(
            self.operations.for_request(&task.user_id, "loop-archive"),
            Arc::new(Supervisor {
                accounts: self.accounts.clone(),
                account: account.clone(),
                store: self.store.clone(),
                harness: self.harness.clone(),
            }),
            self.events.clone(),
            self.private_roots.clone(),
            task.thread_id.clone(),
            self.store.clone(),
            task.user_id.clone(),
            self.ptys.clone(),
        );
        self.runtime.block_on(async {
            self.accounts
                .validate(account)
                .map_err(|_| ArchiveStartError::Authority)?;
            tokio::time::timeout(Duration::from_secs(5), operation)
                .await
                .map_err(|_| ArchiveStartError::Failed)?
                .map(|s| s.id)
                .map_err(|_| ArchiveStartError::Failed)
        })
    }

    fn status(&self, user_id: &str, operation_id: &str) -> Result<ArchiveOperation, &'static str> {
        self.operations
            .get(user_id, operation_id)
            .map_err(|_| "archive_status_unavailable")
            .map(|snapshot| match snapshot.map(|s| s.state) {
                Some(OperationState::Succeeded) => ArchiveOperation::Succeeded,
                Some(
                    OperationState::Failed | OperationState::Cancelled | OperationState::TimedOut,
                ) => ArchiveOperation::Failed,
                Some(_) => ArchiveOperation::Pending,
                None => ArchiveOperation::Missing,
            })
    }

    fn cancel(&self, user_id: &str, operation_id: &str, account: &AccountLease) {
        if self.accounts.validate(account).is_err() {
            return;
        }
        let _ = self
            .operations
            .cancel(user_id, operation_id, "loop-archive");
    }
}

struct Supervisor {
    accounts: Arc<dyn AuthSessionPort>,
    account: AccountLease,
    store: Arc<Store>,
    harness: Arc<HarnessHostRuntime>,
}
struct Lease {
    _guard: tokio::sync::OwnedRwLockWriteGuard<()>,
}
impl ArchiveLease for Lease {}

impl ArchiveSupervisor for Supervisor {
    fn admit_thread_archive<'a>(
        &'a self,
        user_id: &'a str,
        thread_id: &'a str,
    ) -> ArchiveAdmissionFuture<'a> {
        Box::pin(async move {
            self.accounts
                .validate(&self.account)
                .map_err(|_| unavailable())?;
            let guard = tokio::time::timeout(
                Duration::from_secs(10),
                self.harness.admit_thread_archive(user_id, thread_id),
            )
            .await
            .map_err(|_| unavailable())?;
            self.accounts
                .validate(&self.account)
                .map_err(|_| unavailable())?;
            let store = self.store.clone();
            let user = user_id.to_string();
            let thread = thread_id.to_string();
            let idle = tokio::time::timeout(
                Duration::from_secs(2),
                tokio::task::spawn_blocking(move || {
                    store.achieved_archive_workspace_idle(&user, &thread)
                }),
            )
            .await;
            if !matches!(idle, Ok(Ok(Ok(true)))) {
                return Err(unavailable());
            }
            self.accounts
                .validate(&self.account)
                .map_err(|_| unavailable())?;
            Ok(Box::new(Lease { _guard: guard }) as Box<dyn ArchiveLease>)
        })
    }

    fn close_thread_sessions<'a>(
        &'a self,
        user_id: String,
        thread_id: String,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), ServiceError>> + Send + 'a>>
    {
        Box::pin(async move {
            self.accounts
                .validate(&self.account)
                .map_err(|_| unavailable())?;
            tokio::time::timeout(
                Duration::from_secs(30),
                close_thread_sessions_for_archive(self.harness.clone(), user_id, thread_id),
            )
            .await
            .map_err(|_| unavailable())?
        })
    }
}

fn unavailable() -> ServiceError {
    ServiceError::new(
        "archive_busy",
        "Exec could not archive this workspace right now.",
        true,
    )
}
