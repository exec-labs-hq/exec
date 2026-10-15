//! Paste: one pasteboard snapshot, then prepare, sequential image adoption and one commit.
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::{adopt::adopt, bounded, pasteboard, port::Port};
use crate::studio::{deadline::Deadline, import_job::Point};

pub(super) async fn paste<P: Port>(
    port: &P,
    deadline: Deadline,
    state_vector: Option<String>,
    at: Option<Point>,
) -> Result<Value, ServiceError> {
    bounded(deadline, port.check()).await?;
    let snapshot = bounded(deadline, port.read_pasteboard()).await?;
    let html = match snapshot.html {
        Some(html) if pasteboard::is_scene(&html) => html,
        _ if snapshot.image => return Ok(json!({"kind":"image"})),
        _ => return Ok(json!({"kind":"none"})),
    };
    let committed = adopt(port, deadline, html, state_vector, at)
        .await?
        .committed;
    Ok(
        json!({"kind":"scene","nodeIds":committed.node_ids,"update":committed.update,"history":committed.history}),
    )
}
