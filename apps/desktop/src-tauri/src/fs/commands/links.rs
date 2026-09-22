use std::sync::Arc;

use tauri::State;

use crate::auth::AuthService;
use crate::fs::{
    current_user, run_finite_fs, workspace_file_link_entry, workspace_worktree, FileEntry,
};
use crate::reliability::ServiceError;
use crate::store::Store;

/// Resolve a simple Markdown file reference only within the caller's active worktree.
#[tauri::command(rename_all = "snake_case")]
pub async fn resolve_workspace_file_link(
    thread_id: String,
    relative_path: String,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<Option<FileEntry>, ServiceError> {
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    run_finite_fs(move || {
        let worktree = workspace_worktree(&store, &user_id, &thread_id)?;
        workspace_file_link_entry(&worktree, &relative_path)
    })
    .await
}
