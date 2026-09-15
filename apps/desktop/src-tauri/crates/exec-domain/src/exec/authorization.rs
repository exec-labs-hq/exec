//! Registered-worktree authorization for disk operations.

use super::*;

pub async fn registered_root(
    worktree_path: String,
    store: Arc<Store>,
    user_id: String,
) -> Result<PathBuf, ServiceError> {
    tokio::task::spawn_blocking(move || {
        let roots = store.registered_roots(&user_id).map_err(|_| path_error())?;
        ensure_registered_path(Path::new(&worktree_path), &roots).map_err(|_| path_error())
    })
    .await
    .map_err(|_| ServiceError::internal())?
}
