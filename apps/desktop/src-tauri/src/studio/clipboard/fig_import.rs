//! Figma import: a selected `.fig` is read into scene HTML by the host, then adopted exactly as a paste.
use std::path::PathBuf;
use std::sync::Arc;

use base64::Engine;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::{
    adopt::adopt,
    bounded,
    port::{JobPort, Port},
    replies,
};
use crate::studio::{deadline::Deadline, fig_file, file_job::FileJob, host::errors};

/// `fig` is already a checked archive. Layers keep the viewport placement a paste gives them, the
/// whole import is one person step, and the result is the same shape an image import reports.
pub(super) async fn import_fig<P: Port>(
    port: &P,
    deadline: Deadline,
    fig: Vec<u8>,
) -> Result<Value, ServiceError> {
    fig_file::check_archive(&fig)?;
    bounded(deadline, port.check()).await?;
    let reply = bounded(
        deadline,
        port.call(
            "import.fig",
            json!({"projectId":port.project_id(),
            "fig":base64::engine::general_purpose::STANDARD.encode(&fig)}),
        ),
    )
    .await?;
    let html = replies::fig_html(&reply)?;
    bounded(deadline, port.check()).await?;
    let adopted = adopt(port, deadline, html, None, None).await?;
    Ok(json!({"kind":"import","hashes":adopted.hashes,"nodeIds":adopted.committed.node_ids}))
}

/// Reads the dialog-selected file on the bounded blocking pool, then imports it for this operation's client.
pub(crate) async fn run_import_fig(
    job: Arc<FileJob>,
    path: PathBuf,
) -> Result<Value, ServiceError> {
    let client = job
        .operation
        .client_id
        .clone()
        .ok_or_else(errors::invalid)?;
    let fig = job
        .blocking(move |_| fig_file::read_selected(&path))
        .await?;
    let deadline = job.deadline;
    import_fig(&JobPort { job, client }, deadline, fig).await
}
