//! Reader callbacks enqueue bounded metadata; parsing/files/renderer emission run off-reader.
use std::sync::atomic::Ordering;
use std::sync::{Arc, Weak};

use serde_json::{json, Value};
use tokio::sync::mpsc;

use super::state::StudioState;

pub(super) const CATALOG_CHANGED: &str = "studio://catalog-changed";

pub(super) fn catalog_change(thread_id: &str) -> Value {
    json!({"threadId": thread_id})
}

pub(super) fn publish_catalog_change(app: &tauri::AppHandle, thread_id: &str) {
    super::popout::emit_studio(app, CATALOG_CHANGED, catalog_change(thread_id));
}

pub(crate) type QueuedEvent = (u64, Value);
pub(crate) fn start(state: Weak<StudioState>, mut queue: mpsc::Receiver<QueuedEvent>) {
    tauri::async_runtime::spawn(async move {
        while let Some((generation, event)) = queue.recv().await {
            let Some(state) = state.upgrade() else {
                return;
            };
            if generation != state.host.generation()
                || state.require_epoch(state.auth.transition_epoch()).is_err()
            {
                continue;
            }
            let Some(name) = event.get("name").and_then(Value::as_str) else {
                continue;
            };
            let Some(data) = event.get("data").cloned() else {
                continue;
            };
            if name == "native.host" {
                if data
                    .get("state")
                    .and_then(Value::as_str)
                    .is_some_and(|value| {
                        matches!(value, "starting" | "ready" | "restarting" | "failed")
                    })
                {
                    super::popout::emit_studio(
                        &state.app,
                        "studio://host",
                        json!({"state":data["state"]}),
                    );
                }
                continue;
            }
            let Some(id) = data
                .get("projectId")
                .and_then(Value::as_str)
                .map(str::to_owned)
            else {
                continue;
            };
            let project = state
                .projects
                .lock()
                .ok()
                .and_then(|projects| projects.get(&id).cloned());
            let Some(project) = project else {
                continue;
            };
            if project.grant.local_epoch != state.auth.transition_epoch()
                || project.generation.load(Ordering::Acquire) != generation
            {
                continue;
            }
            let _lease = state.host.lease();
            let Some(connection) = state
                .host
                .current_connection(project.grant.local_epoch, generation)
            else {
                continue;
            };
            let current = || {
                state.require_epoch(project.grant.local_epoch).is_ok()
                    && state
                        .project(&id, None)
                        .is_ok_and(|current| Arc::ptr_eq(&current, &project))
                    && state
                        .host
                        .current_connection(project.grant.local_epoch, generation)
                        .is_some_and(|current| Arc::ptr_eq(&current, &connection))
            };
            let fail = || {
                if current() {
                    state.host.fail_current(generation);
                }
            };
            let publish = |name: &str, data: Value| {
                if current() {
                    super::popout::emit_studio(&state.app, name, data);
                }
            };
            super::event_worker::process_project_event(
                super::event_worker::RetainedEvent {
                    project: project.clone(),
                    connection: connection.clone(),
                    generation,
                    blobs: &state.blobs,
                    io: state.io.clone(),
                    current: &current,
                    fail: &fail,
                    publish: &publish,
                },
                name,
                data,
            )
            .await;
        }
    });
}

pub(crate) fn operation(
    state: &Arc<StudioState>,
    operation: &super::file_operations::Operation,
    status: super::file_operations::Status,
) {
    if matches!(operation.kind, super::file_operations::Kind::Clipboard)
        || state.require_epoch(operation.epoch).is_err()
    {
        return;
    }
    let allowed = state
        .projects
        .lock()
        .ok()
        .and_then(|projects| projects.get(&operation.project_id).cloned())
        .is_some_and(|project| project.grant.account_epoch == operation.account_epoch);
    if allowed {
        super::popout::emit_studio(
            &state.app,
            "studio://file-operation",
            json!({"projectId":operation.project_id,
            "operationToken":operation.token,"kind":operation.kind,"status":status}),
        );
    }
}
