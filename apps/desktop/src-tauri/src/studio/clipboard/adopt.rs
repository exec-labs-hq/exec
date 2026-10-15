//! Adopting scene HTML: prepare, sequential image adoption, one commit. Paste and Figma import share it.
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::{
    bounded,
    port::Port,
    replies::{self, Committed},
};
use crate::studio::{deadline::Deadline, host::errors, import_job::Point};

pub(super) struct Adopted {
    pub(super) committed: Committed,
    /// The images installed for these layers, in the order the host named them.
    pub(super) hashes: Vec<String>,
}

pub(super) async fn adopt<P: Port>(
    port: &P,
    deadline: Deadline,
    html: String,
    state_vector: Option<String>,
    at: Option<Point>,
) -> Result<Adopted, ServiceError> {
    let mut args = json!({"projectId":port.project_id(),"clientId":port.client_id(),"html":html});
    if let Some(at) = at {
        args["at"] = json!({"x":at.x,"y":at.y});
    }
    let prepared =
        replies::prepared(&bounded(deadline, port.call("clipboard.prepare", args)).await?)?;
    let mut hashes = Vec::with_capacity(prepared.images.len());
    for image in prepared.images {
        let media = bounded(deadline, port.install(image.bytes)).await?;
        // The host named the bytes by their SHA-1; an installed file that hashes elsewhere is refused.
        if media.hash != image.hash {
            return Err(errors::invalid());
        }
        let reply = bounded(
            deadline,
            port.call(
                "media.register",
                json!({"projectId":port.project_id(),"hash":media.hash,"ext":media.ext,"mime":media.mime,
                "bytes":media.bytes,"width":media.width,"height":media.height,"source":media.source}),
            ),
        )
        .await?;
        replies::registered(&reply)?;
        hashes.push(media.hash.clone());
        port.remember(media)?;
        bounded(deadline, port.check()).await?;
    }
    let mut args = json!({"projectId":port.project_id(),"clientId":port.client_id(),"actor":port.actor(),
        "update":prepared.update,"nodeIds":prepared.node_ids.clone()});
    if let Some(vector) = state_vector {
        args["stateVector"] = Value::String(vector);
    }
    let reply = bounded(deadline, port.call("clipboard.commit", args)).await?;
    let committed = replies::committed(&reply, &prepared.node_ids)?;
    bounded(deadline, port.check()).await?;
    Ok(Adopted { committed, hashes })
}
