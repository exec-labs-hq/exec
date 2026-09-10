//! The inbox, as commands.
//!
//! Every one is workspace-scoped: a notification belongs to an account *and* a
//! workspace, and somebody with two workspaces must not be able to read or
//! answer one from the other. Reads treat "no workspace chosen yet" as an empty
//! inbox rather than an error, because it is an ordinary state and a refusal
//! would make the surface look broken.

use std::sync::Arc;

use tauri::{AppHandle, Emitter, State};

use crate::auth::AuthService;
use crate::reliability::ServiceError;
use crate::store::notifications::{
    InboxCursor, InboxFilter, NotificationRecord, NotificationSummary, NotificationWrite,
};
use crate::store::Store;

fn signed_out() -> ServiceError {
    ServiceError::new("signed_out", "Sign in to see your notifications.", false)
}

fn unavailable() -> ServiceError {
    ServiceError::new(
        "unavailable",
        "Notifications are unavailable right now.",
        true,
    )
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// The signed-in person and the workspace they are looking at, when there is
/// one.
fn scope(auth: &AuthService) -> Result<Option<(String, String)>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(signed_out)?;
    Ok(auth
        .active_organization_id()
        .map(|organization_id| (user_id, organization_id)))
}

async fn blocking<T, F>(work: F) -> Result<T, ServiceError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(work).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(message)) => Err(ServiceError::new("notification_refused", &message, false)),
        Err(_) => Err(unavailable()),
    }
}

/// A page of the inbox.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_list_notifications(
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    filter: String,
    source: Option<String>,
    after_occurred_at_ms: Option<i64>,
    after_id: Option<String>,
) -> Result<Vec<NotificationRecord>, ServiceError> {
    let Some((user_id, organization_id)) = scope(&auth)? else {
        return Ok(Vec::new());
    };
    let (filter, source) = match (filter.as_str(), source) {
        ("needs_action", _) => (InboxFilter::NeedsAction, None),
        ("source", Some(source)) => (InboxFilter::Source, Some(source)),
        _ => (InboxFilter::All, None),
    };
    // Both halves of the cursor or neither: half a keyset cursor would silently
    // page from the wrong place.
    let after = match (after_occurred_at_ms, after_id) {
        (Some(occurred_at_ms), Some(id)) => Some(InboxCursor { occurred_at_ms, id }),
        _ => None,
    };
    let list_store = store.inner().clone();
    blocking(move || {
        list_store.list_notifications(&user_id, &organization_id, filter, source.as_deref(), after)
    })
    .await
}

/// The badge and the per-source rail counts, in one round trip.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_notification_summary(
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<NotificationSummary, ServiceError> {
    let Some((user_id, organization_id)) = scope(&auth)? else {
        return Ok(NotificationSummary::default());
    };
    let summary_store = store.inner().clone();
    blocking(move || summary_store.notification_summary(&user_id, &organization_id)).await
}

/// Mark rows read. An empty list means everything in this workspace, which is
/// what opening the inbox does.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_mark_notifications_read(
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    ids: Vec<String>,
) -> Result<(), ServiceError> {
    let Some((user_id, organization_id)) = scope(&auth)? else {
        return Ok(());
    };
    let read_store = store.inner().clone();
    blocking(move || {
        read_store.mark_notifications_read(&user_id, &organization_id, &ids, now_ms())
    })
    .await?;
    let _ = app.emit("exec://notifications-changed", ());
    Ok(())
}

/// Take one row out of every list.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_dismiss_notification(
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    id: String,
) -> Result<(), ServiceError> {
    let Some((user_id, organization_id)) = scope(&auth)? else {
        return Ok(());
    };
    let dismiss_store = store.inner().clone();
    blocking(move || dismiss_store.dismiss_notification(&user_id, &organization_id, &id, now_ms()))
        .await?;
    let _ = app.emit("exec://notifications-changed", ());
    Ok(())
}

/// One condition a producer is reporting as open right now.
#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCondition {
    pub kind: String,
    pub subject_id: String,
    pub subject_kind: String,
    pub group_key: Option<String>,
    pub project_id: Option<String>,
    pub reason_code: Option<String>,
    /// Ids, counts, and the subject's own display name. Never prose.
    pub params: serde_json::Value,
    pub item_count: Option<i64>,
    pub occurred_at_ms: Option<i64>,
}

/// State every condition currently open for one source.
///
/// This is how a producer whose truth lives elsewhere - a plan index in the
/// cloud, read by the window that owns it - keeps the inbox correct, including
/// closing alerts somebody resolved on another computer.
///
/// The caller must only reach here having actually read its source. An empty
/// list means "nothing is open", which is a fact worth acting on; calling this
/// because a read *failed* would clear a workspace's alerts on a network blip.
/// The renderer is trusted for no more than that: the kind must be one Exec
/// describes, and it must belong to the source being reconciled.
#[tauri::command(rename_all = "snake_case")]
pub async fn exec_reconcile_notifications(
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    source: String,
    open: Vec<OpenCondition>,
) -> Result<(), ServiceError> {
    let Some((user_id, organization_id)) = scope(&auth)? else {
        return Ok(());
    };
    let now = now_ms();
    let mut writes = Vec::with_capacity(open.len());
    for condition in open {
        let params = serde_json::to_string(&condition.params).unwrap_or_else(|_| "{}".into());
        writes.push(NotificationWrite {
            // An alert keys on its subject, so re-reading the same index
            // updates one row rather than growing a list.
            dedupe_key: format!("{}:{}", condition.kind, condition.subject_id),
            kind: condition.kind,
            subject_kind: condition.subject_kind,
            subject_id: condition.subject_id,
            group_key: condition.group_key,
            project_id: condition.project_id,
            reason_code: condition.reason_code,
            params,
            item_count: condition.item_count.unwrap_or(1).max(1),
            occurred_at_ms: condition.occurred_at_ms.unwrap_or(now),
        });
    }
    let reconcile_store = store.inner().clone();
    blocking(move || {
        reconcile_store.reconcile_notifications(&user_id, &organization_id, &source, &writes, now)
    })
    .await?;
    let _ = app.emit("exec://notifications-changed", ());
    Ok(())
}
