//! Native commands behind the Task panel's Browser resources.
//!
//! Each call authenticates the current account on a worker thread, asks the daemon to verify the
//! owned, undeleted Personal Task and read its saved receipts (`personal_browser_pages`), and only
//! then consults native's page ledger (`task_resources`). Nothing blocks an OS callback, and nothing
//! is queued to the main thread, so an account change mid-call just refuses the answer.
//!
//! Root wiring: register `browser_task_*` in the invoke handler, and the
//! daemon operation `personal_browser_pages` in the operation registry and `filesystem.rs`.

use std::sync::{atomic::Ordering, Arc};

use exec_domain::orchestration::service::TaskBrowserPages;
use serde_json::json;
use tauri::{AppHandle, Manager};

use super::task_resources::{self, TaskBrowserCreated, TaskBrowserList, TaskBrowserOpen};
use super::{AccountFence, BrowserState};
use crate::auth::AuthService;
use crate::daemon_supervisor::DaemonSupervisor;

const SIGNED_OUT: &str = "Sign in to continue.";
const UNAVAILABLE: &str = "That page is not available.";

/// The verified Task for `thread_id`, valid only while the same account stays signed in.
async fn verified(
    app: &AppHandle,
    thread_id: String,
) -> Result<
    (
        TaskBrowserPages,
        Arc<AuthService>,
        u64,
        Option<AccountFence>,
    ),
    String,
> {
    let auth = app
        .try_state::<Arc<AuthService>>()
        .ok_or(SIGNED_OUT)?
        .inner()
        .clone();
    let user = auth.current_user_id().ok_or(SIGNED_OUT)?;
    // Captured before the daemon call: a transition during it leaves the fence already closed.
    let fence = AccountFence::capture(app);
    let epoch = auth.transition_epoch();
    let supervisor = app
        .try_state::<Arc<DaemonSupervisor>>()
        .ok_or(UNAVAILABLE)?
        .inner()
        .clone();
    let value = tauri::async_runtime::spawn_blocking(move || {
        supervisor.call(
            "personal_browser_pages".to_owned(),
            json!({ "thread_id": thread_id }),
        )
    })
    .await
    .map_err(|_| UNAVAILABLE)?
    .map_err(|error| error.message)?;
    let task: TaskBrowserPages = serde_json::from_value(value).map_err(|_| UNAVAILABLE)?;
    still_current(&auth, &user, epoch)
        .then_some(())
        .filter(|_| task.user_id == user)
        .ok_or(SIGNED_OUT)?;
    Ok((task, auth, epoch, fence))
}

fn still_current(auth: &AuthService, user: &str, epoch: u64) -> bool {
    auth.current_user_id().as_deref() == Some(user) && auth.transition_epoch() == epoch
}

/// Admit the first navigation of a person-created Browser tab for one writable Task.
#[tauri::command]
pub async fn browser_task_create(
    app: AppHandle,
    thread_id: String,
) -> Result<TaskBrowserCreated, String> {
    super::reclaim_stale_account_pages(&app);
    let state = app.state::<BrowserState>();
    let console_epoch = state.console_epoch.load(Ordering::Acquire);
    let (task, auth, auth_epoch, fence) = verified(&app, thread_id).await?;
    let created = task_resources::create(&state, &task, fence).map_err(|_| UNAVAILABLE)?;
    if !still_current(&auth, &task.user_id, auth_epoch)
        || state.console_epoch.load(Ordering::Acquire) != console_epoch
    {
        state.cancel_pending_person_page(&created.tab.webview_label);
        return Err(UNAVAILABLE.to_owned());
    }
    Ok(created)
}

/// Browser resources of one Personal Task: live pages and saved addresses.
#[tauri::command]
pub async fn browser_task_list(
    app: AppHandle,
    thread_id: String,
) -> Result<TaskBrowserList, String> {
    super::reclaim_stale_account_pages(&app);
    let (task, ..) = verified(&app, thread_id).await?;
    Ok(task_resources::list(&app.state::<BrowserState>(), &task))
}

/// Open one Browser resource. `reopen` is the person's explicit choice to reopen a saved address
/// in a fresh page after the original is gone. It never restores agent control.
#[tauri::command]
pub async fn browser_task_open(
    app: AppHandle,
    thread_id: String,
    resource_id: String,
    reopen: Option<bool>,
) -> Result<TaskBrowserOpen, String> {
    super::reclaim_stale_account_pages(&app);
    let (task, auth, epoch, fence) = verified(&app, thread_id).await?;
    let outcome = task_resources::open(
        &app.state::<BrowserState>(),
        &task,
        &resource_id,
        reopen == Some(true),
        fence,
    )
    .map_err(|_| UNAVAILABLE)?;
    // The account may have changed while the answer was prepared: refuse rather than hand it over.
    if !still_current(&auth, &task.user_id, epoch) {
        return Err(SIGNED_OUT.to_owned());
    }
    Ok(outcome)
}
