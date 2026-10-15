//! Copy: the host encodes, native writes HTML and text in one pasteboard transaction last.
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::{bounded, port::Port, replies, validate_node_ids};
use crate::studio::deadline::Deadline;

pub(super) async fn copy<P: Port>(
    port: &P,
    deadline: Deadline,
    node_ids: &[String],
) -> Result<Value, ServiceError> {
    validate_node_ids(node_ids)?;
    bounded(deadline, port.check()).await?;
    let reply = bounded(
        deadline,
        port.call(
            "clipboard.copy",
            json!({"projectId":port.project_id(),"clientId":port.client_id(),"nodeIds":node_ids}),
        ),
    )
    .await?;
    let (html, text) = replies::copy(&reply)?;
    // Authority and the deadline are repeated immediately before the only external effect.
    bounded(deadline, port.check()).await?;
    bounded(deadline, port.write_pasteboard(html, text)).await?;
    Ok(json!({}))
}
