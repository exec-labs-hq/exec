//! One selected image at a time, immutable files first and person placement last.
use std::path::PathBuf;
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{file_job::FileJob, host::errors, media_files, raster, validation};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Replacement {
    pub(super) node_id: String,
    pub(super) fill_index: u64,
    pub(super) expected_hash: String,
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Point {
    pub(super) x: f64,
    pub(super) y: f64,
}

pub(super) fn validate(
    source: &str,
    drop_token: Option<&str>,
    at: Option<&Point>,
    replace: Option<&Replacement>,
) -> Result<(), ServiceError> {
    if !matches!(source, "dialog" | "clipboard" | "drop")
        || (source == "drop") != drop_token.is_some()
        || at.is_some_and(|at| !at.x.is_finite() || !at.y.is_finite())
    {
        return Err(errors::invalid());
    }
    if let Some(token) = drop_token {
        if !super::exchange_marker::uuid_name(token) {
            return Err(errors::invalid());
        }
    }
    if let Some(replace) = replace {
        if source != "dialog"
            || at.is_some()
            || drop_token.is_some()
            || replace.fill_index > 99_999
            || !super::manifest::image_reference(&replace.expected_hash, "png")
        {
            return Err(errors::invalid());
        }
        validation::id(&replace.node_id)?;
    }
    Ok(())
}

pub(super) async fn import(
    job: Arc<FileJob>,
    paths: Option<Vec<PathBuf>>,
    at: Option<Point>,
    replace: Option<Replacement>,
) -> Result<Value, ServiceError> {
    job.check().await?;
    let mut hashes = Vec::new();
    let inputs = paths
        .map(|paths| paths.into_iter().map(Some).collect::<Vec<_>>())
        .unwrap_or_else(|| vec![None]);
    if inputs.is_empty() || inputs.len() > 64 || (replace.is_some() && inputs.len() != 1) {
        return Err(errors::invalid());
    }
    for input in inputs {
        let bytes = job
            .blocking(move |_| match input {
                Some(path) => media_files::read_selected(&path),
                None => raster::clipboard_png(),
            })
            .await?;
        let media = job
            .blocking(move |job| media_files::install(&job.project, &bytes, || job.check_effect()))
            .await?;
        let args = json!({"projectId":job.project.id,"hash":media.hash,"ext":media.ext,"mime":media.mime,
            "bytes":media.bytes,"width":media.width,"height":media.height,"source":media.source});
        let reply = job.call("media.register", args).await?;
        if reply.as_object().is_none_or(|object| !object.is_empty()) {
            return Err(errors::unavailable());
        }
        job.project
            .media
            .lock()
            .map_err(|_| errors::unavailable())?
            .insert(media.hash.clone(), media.clone());
        hashes.push(media.hash);
    }
    let client = job
        .operation
        .client_id
        .as_deref()
        .ok_or_else(errors::invalid)?;
    let (op, args) = match replace {
        Some(replace) => (
            "media.replace",
            json!({"projectId":job.project.id,"clientId":client,"actor":job.operation.grant.actor,
            "nodeId":replace.node_id,"fillIndex":replace.fill_index,"expectedHash":replace.expected_hash,"hash":hashes[0]}),
        ),
        None => {
            let mut args = json!({"projectId":job.project.id,"clientId":client,"actor":job.operation.grant.actor,"hashes":hashes});
            if let Some(at) = at {
                args["at"] = json!({"x":at.x,"y":at.y});
            }
            ("media.place", args)
        }
    };
    let reply = job.call(op, args).await?;
    let ids = reply
        .get("nodeIds")
        .and_then(Value::as_array)
        .filter(|ids| ids.len() == hashes.len())
        .ok_or_else(errors::unavailable)?;
    for id in ids {
        validation::id(id.as_str().ok_or_else(errors::unavailable)?)?;
    }
    job.check().await?;
    Ok(json!({"kind":"import","hashes":hashes,"nodeIds":ids}))
}
