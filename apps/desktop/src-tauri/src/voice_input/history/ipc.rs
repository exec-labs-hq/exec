use std::sync::atomic::Ordering;
use std::time::Instant;

use tauri::{Manager, Runtime, Webview};
use tokio::sync::oneshot;

use crate::voice_input::console_only;

use super::store::{self, Page, Query, Status};
use super::worker::{Change, Read, Write};
use super::{changed, observe, Failure, History, Owner};

type Response<T> = Result<T, String>;

#[tauri::command(rename_all = "camelCase")]
pub(crate) async fn voice_history_list<R: Runtime>(
    webview: Webview<R>,
    history: tauri::State<'_, History>,
    user_id: String,
    query: Query,
) -> Response<Page> {
    let owner = authorize(&webview, &user_id, query.valid(), "list")?;
    let revision = history.revision.load(Ordering::Acquire);
    let (reply, receive) = oneshot::channel();
    history
        .read(owner.clone(), Read::List(query, reply))
        .map_err(Failure::copy)?;
    read_response(&history, owner, revision, receive).await
}

#[tauri::command(rename_all = "camelCase")]
pub(crate) async fn voice_history_status<R: Runtime>(
    webview: Webview<R>,
    history: tauri::State<'_, History>,
    user_id: String,
) -> Response<Status> {
    let owner = authorize(&webview, &user_id, true, "status")?;
    let revision = history.revision.load(Ordering::Acquire);
    let (reply, receive) = oneshot::channel();
    history
        .read(owner.clone(), Read::Status(reply))
        .map_err(Failure::copy)?;
    read_response(&history, owner, revision, receive).await
}

#[tauri::command(rename_all = "camelCase")]
pub(crate) async fn voice_history_delete<R: Runtime>(
    webview: Webview<R>,
    history: tauri::State<'_, History>,
    user_id: String,
    id: String,
) -> Response<()> {
    let valid = store::valid_id(&id);
    update(&webview, &history, &user_id, valid, Change::Delete(id)).await
}

#[tauri::command(rename_all = "camelCase")]
pub(crate) async fn voice_history_clear<R: Runtime>(
    webview: Webview<R>,
    history: tauri::State<'_, History>,
    user_id: String,
) -> Response<()> {
    update(&webview, &history, &user_id, true, Change::Clear).await
}

#[tauri::command(rename_all = "camelCase")]
pub(crate) async fn voice_history_set_enabled<R: Runtime>(
    webview: Webview<R>,
    history: tauri::State<'_, History>,
    user_id: String,
    enabled: bool,
) -> Response<()> {
    update(
        &webview,
        &history,
        &user_id,
        true,
        Change::SetEnabled(enabled),
    )
    .await
}

async fn update<R: Runtime>(
    webview: &Webview<R>,
    history: &History,
    user_id: &str,
    valid: bool,
    change: Change,
) -> Response<()> {
    let owner = authorize(webview, user_id, valid, change.operation())?;
    let (reply, receive) = oneshot::channel();
    history
        .write(Write::Change(owner, change, reply))
        .map_err(Failure::copy)?;
    if response(receive).await? {
        changed(webview.app_handle(), user_id);
    }
    Ok(())
}

async fn read_response<T>(
    history: &History,
    owner: Owner,
    revision: u64,
    receive: oneshot::Receiver<super::Result<T>>,
) -> Response<T> {
    let value = response(receive).await?;
    owner.current().map_err(Failure::copy)?;
    // A concurrent deletion or toggle can invalidate the reader's WAL snapshot.
    if history.revision.load(Ordering::Acquire) != revision {
        return Err(Failure::Busy.copy());
    }
    Ok(value)
}

async fn response<T>(receive: oneshot::Receiver<super::Result<T>>) -> Response<T> {
    receive
        .await
        .map_err(|_| Failure::Unavailable.copy())?
        .map_err(Failure::copy)
}

fn authorize<R: Runtime>(
    webview: &Webview<R>,
    user_id: &str,
    valid: bool,
    operation: &'static str,
) -> Response<Owner> {
    console_only(webview)?;
    let started = Instant::now();
    let scope = if valid {
        Owner::capture(webview.app_handle()).and_then(|owner| {
            (owner.id == user_id)
                .then_some(owner)
                .ok_or(Failure::Unavailable)
        })
    } else {
        Err(Failure::Invalid)
    };
    scope.map_err(|error| {
        observe(operation, started, Err(error));
        error.copy()
    })
}
