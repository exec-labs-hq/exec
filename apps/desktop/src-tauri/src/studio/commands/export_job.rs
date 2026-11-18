//! One user-paced "save to a file" export: dialog, host render, checked write, one bounded deadline.
use std::sync::Arc;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use super::admission;
use crate::studio::{
    authority,
    deadline::Deadline,
    export_file,
    file_dialogs::{self, Save},
    file_job::FileJob,
    file_operations::Kind,
    host::errors,
    state::StudioState,
};

/// What differs between exports; the dialog, authority, retention and write are shared.
pub(super) struct Export {
    pub(super) kind: Kind,
    /// The result's `kind`, as the UI contract names it.
    pub(super) label: &'static str,
    pub(super) save: &'static Save,
    /// The host op that renders the bytes.
    pub(super) op: &'static str,
    /// Checks the host reply and returns the exact bytes to write; nothing else reaches disk.
    pub(super) decode: fn(&Value) -> Result<Vec<u8>, ServiceError>,
}

/// `args` are the host op's arguments without `projectId`, which this owner adds from the grant.
pub(super) async fn start(
    webview: &CallerWebview,
    state: &Arc<StudioState>,
    project_id: String,
    args: Map<String, Value>,
    export: Export,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(webview, state).await?;
    let (project, grant) = authority::project_readable(state, &project_id, None, deadline).await?;
    let host_lease = state.host.owned_lease();
    let generation = project
        .generation
        .load(std::sync::atomic::Ordering::Acquire);
    let connection = state
        .host
        .current_connection(grant.local_epoch, generation)
        .ok_or_else(errors::unavailable)?;
    let operation = state
        .file_operations
        .start(project_id, None, &grant, export.kind, true)?;
    let token = operation.token.clone();
    let selected = file_dialogs::save_file(&state.app, operation.clone(), export.save);
    let owner = state.clone();
    tauri::async_runtime::spawn(async move {
        let result = async {
            let paths = file_dialogs::selection(selected, &operation).await?;
            if paths.len() != 1 {
                return Err(errors::invalid());
            }
            let job = Arc::new(FileJob {
                state: owner,
                project,
                operation: operation.clone(),
                connection,
                deadline: Deadline::command(),
                _lease: host_lease,
            });
            let mut args = args;
            args.insert("projectId".into(), json!(job.project.id));
            let value = job.call(export.op, Value::Object(args)).await?;
            let bytes = (export.decode)(&value)?;
            let path = paths.into_iter().next().ok_or_else(errors::invalid)?;
            let label = job
                .blocking(move |job| export_file::write(&path, &bytes, || job.check_effect()))
                .await?;
            job.check().await?;
            Ok(json!({"kind":export.label,"savedPathLabel":label}))
        }
        .await;
        operation.finish(result);
    });
    Ok(json!({"state":"pending","operationToken":token}))
}
