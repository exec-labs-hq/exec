//! Archive an inactive checkout without asking a person or stopping their work.

use super::archive::archive_ref;
use super::archive_finalization::ArchiveFinalization;
use super::inactive_worktree_git::clean_checkpoint_commit;
use super::*;

pub struct InactiveWorktreeArchive {
    pub operations: Arc<dyn Operations>,
    pub store: Arc<Store>,
    pub private_roots: PrivateRoots,
    pub visible_roots: VisibleRoots,
    pub user_id: String,
}

pub(super) struct VerifiedInactiveCheckout {
    pub(super) commit: String,
    pub(super) expected_path: PathBuf,
    pub(super) permitted: Arc<dyn Fn() -> bool + Send + Sync>,
    pub(super) removal_lease:
        Box<dyn FnOnce(String) -> Option<Box<dyn ArchiveLease>> + Send + Sync>,
}

impl InactiveWorktreeArchive {
    /// The caller holds exclusive thread admission through this call. `claim`
    /// must recheck liveness and change the durable thread state atomically.
    pub async fn run(
        self,
        thread: Thread,
        claim: impl FnOnce(String) -> Result<bool, ServiceError> + Send + 'static,
        permitted: Arc<dyn Fn() -> bool + Send + Sync>,
        removal_lease: impl FnOnce(String) -> Option<Box<dyn ArchiveLease>> + Send + Sync + 'static,
    ) -> Result<(), ServiceError> {
        if !cleanup_permitted(&permitted).await {
            return Ok(());
        }
        let Some(repository_id) = thread.repository_id.clone() else {
            return Ok(());
        };
        let store = self.store.clone();
        let user = self.user_id.clone();
        let repo_id = repository_id.clone();
        let Some(repository) =
            tokio::task::spawn_blocking(move || store.repository(&user, &repo_id))
                .await
                .map_err(|_| db_error())?
                .map_err(|_| db_error())?
        else {
            return Ok(());
        };
        let expected_path = crate::paths::allocate_worktree_path(
            &self.visible_roots,
            &repository.name,
            &repository.id,
            &thread.id,
        );
        if Path::new(&thread.worktree_path) != expected_path {
            return Ok(());
        }
        let archive_ref = archive_ref(&thread.id)?;
        let receipt_path = crate::paths::allocate_archive_receipt_path(
            &self.private_roots,
            &repository.name,
            &repository.id,
            &thread.id,
        );
        let (snapshot, cancellation) = accept(
            self.operations.as_ref(),
            OperationKind::ArchiveWorktree,
            Some(thread.worktree_path.clone()),
            "Checking inactive worktree…",
        )?;
        let operation_id = snapshot.id;
        let commit = clean_checkpoint_commit(
            &self.operations,
            &operation_id,
            &repository,
            &thread,
            &expected_path,
            &cancellation,
        )
        .await;
        let commit = match commit {
            Ok(commit) if cleanup_permitted(&permitted).await => commit,
            result => {
                return skip(self.operations.as_ref(), &operation_id, result.err());
            }
        };
        let claim_id = operation_id.clone();
        match tokio::task::spawn_blocking(move || claim(claim_id)).await {
            Ok(Ok(true)) => {}
            Ok(Ok(false)) => return skip(self.operations.as_ref(), &operation_id, None),
            Ok(Err(error)) => return skip(self.operations.as_ref(), &operation_id, Some(error)),
            Err(_) => return skip(self.operations.as_ref(), &operation_id, Some(db_error())),
        }
        super::archive_finalization::finish(ArchiveFinalization {
            operations: self.operations,
            store: self.store,
            user_id: self.user_id,
            thread,
            repository,
            repository_id,
            archive_ref,
            receipt_path,
            operation_id,
            cancellation,
            inactive: Some(VerifiedInactiveCheckout {
                commit,
                expected_path,
                permitted,
                removal_lease: Box::new(removal_lease),
            }),
        })
        .await;
        Ok(())
    }
}

fn skip(
    operations: &dyn Operations,
    operation_id: &str,
    reason: Option<ServiceError>,
) -> Result<(), ServiceError> {
    finish_failure(
        operations,
        operation_id,
        OperationState::Cancelled,
        reason.unwrap_or_else(inactive_worktree_protected),
    );
    Ok(())
}

pub(super) fn inactive_worktree_protected() -> ServiceError {
    safe_error(
        "worktree_cleanup_skipped",
        "Exec kept this worktree because it is in use or has local files.",
        false,
    )
}

pub(super) async fn cleanup_permitted(permitted: &Arc<dyn Fn() -> bool + Send + Sync>) -> bool {
    let permitted = permitted.clone();
    tokio::task::spawn_blocking(move || permitted())
        .await
        .unwrap_or(false)
}
