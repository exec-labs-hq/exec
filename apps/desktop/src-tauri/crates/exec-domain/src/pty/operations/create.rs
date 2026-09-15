//! Interactive-shell creation.

use super::super::*;
use crate::store::Store;

#[allow(clippy::too_many_arguments)]
pub fn create_shell(
    context: &AppContext,
    user_id: String,
    owner: SubscriberId,
    id: String,
    thread_id: String,
    cwd: String,
    cols: u16,
    rows: u16,
    manager: &Arc<PtyManager>,
    store: &Store,
) -> Result<(), ServiceError> {
    if id.trim().is_empty() || id.len() > 128 {
        return Err(pty_error(
            "invalid_terminal_id",
            "The terminal could not be started.",
            false,
        ));
    }
    let cwd = validate_thread_worktree(&user_id, &thread_id, Some(cwd.as_str()), store)?;
    spawn_pty(
        context,
        owner,
        id,
        thread_id,
        user_id,
        cwd,
        cols,
        rows,
        PtyLaunch::Shell,
        manager,
        None,
    )
}
