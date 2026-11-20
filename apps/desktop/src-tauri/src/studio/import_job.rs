//! Validated image import pipeline: pre-read checks, ImageIO normalization, and placement/fill/replace.
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{
    file_job::FileJob,
    host::errors,
    import_diagnostics::{
        batch_failure, batch_service_failure, read_selected_for_import, ImportFailure, ImportIssue,
    },
    media_files,
    media_registry::MAX_IMPORT_FILES,
    raster::{self, RasterError},
    validation,
    video::commands::media::{classify_import_path, import_av_into_batch, ImportKind},
};

pub(super) type ImportOutcome = Result<Value, ImportFailure>;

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

pub(crate) enum Target {
    Place { at: Option<Point> },
    Replace(Replacement),
    Fill { node_id: String },
}

pub(super) fn validate(
    source: &str,
    drop_token: Option<&str>,
    at: Option<&Point>,
    replace: Option<&Replacement>,
    fill_node_id: Option<&str>,
) -> Result<Target, ServiceError> {
    if !matches!(source, "dialog" | "clipboard" | "drop")
        || (source == "drop") != drop_token.is_some()
        || at.is_some_and(|at| !at.x.is_finite() || !at.y.is_finite())
        || (replace.is_some() && fill_node_id.is_some())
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
        return Ok(Target::Replace(replace.clone()));
    }
    if let Some(node_id) = fill_node_id {
        if source != "dialog" || at.is_some() || drop_token.is_some() {
            return Err(errors::invalid());
        }
        validation::id(node_id)?;
        return Ok(Target::Fill {
            node_id: node_id.to_owned(),
        });
    }
    Ok(Target::Place { at: at.cloned() })
}

pub(super) async fn import(
    job: Arc<FileJob>,
    paths: Option<Vec<PathBuf>>,
    target: Target,
) -> ImportOutcome {
    job.check().await?;
    let single_only = !matches!(target, Target::Place { .. });
    let inputs = collect_inputs(&job, paths, single_only).await?;
    let (hashes, issues) = prepare_and_register(&job, inputs, single_only).await?;
    let ids = apply_target(&job, target, &hashes, single_only).await?;
    job.check().await?;
    let mut payload = json!({ "kind": "import", "hashes": hashes, "nodeIds": ids });
    if !issues.is_empty() {
        payload["skipped"] = serde_json::to_value(issues).unwrap_or_else(|_| json!([]));
    }
    Ok(payload)
}

async fn collect_inputs(
    job: &Arc<FileJob>,
    paths: Option<Vec<PathBuf>>,
    single_only: bool,
) -> Result<Vec<Option<PathBuf>>, ImportFailure> {
    let paths = match paths {
        Some(paths) => Some(paths),
        None => match job.blocking(|_| raster::clipboard_file_paths()).await? {
            Some(Ok(paths)) => Some(paths),
            Some(Err(count)) => return Err(ImportIssue::too_many_files(count)),
            None => None,
        },
    };
    let inputs = paths
        .map(|paths| paths.into_iter().map(Some).collect::<Vec<_>>())
        .unwrap_or_else(|| vec![None]);
    if inputs.is_empty() || (single_only && inputs.len() != 1) {
        return Err(errors::invalid().into());
    }
    if inputs.len() > MAX_IMPORT_FILES {
        return Err(ImportIssue::too_many_files(inputs.len()));
    }
    Ok(inputs)
}

async fn acquire_transcode_permit(
    job: &FileJob,
) -> Result<tokio::sync::SemaphorePermit<'static>, ServiceError> {
    let remaining = job.deadline.remaining(Duration::from_secs(42))?;
    tokio::select! {
        biased;
        _ = job.operation.cancelled() => Err(errors::unavailable()),
        permit = tokio::time::timeout(remaining, raster::TRANSCODE_PERMITS.acquire()) => {
            permit.map_err(|_| errors::timeout())?.map_err(|_| errors::unavailable())
        }
    }
}

async fn prepare_and_register(
    job: &Arc<FileJob>,
    inputs: Vec<Option<PathBuf>>,
    single_only: bool,
) -> Result<(Vec<String>, Vec<ImportIssue>), ImportFailure> {
    let mut hashes = Vec::new();
    let mut issues = Vec::new();
    let mut first_raster_err: Option<RasterError> = None;
    let mut first_service_err: Option<ServiceError> = None;

    for input in inputs {
        if !single_only {
            if let Some(p) = input
                .as_deref()
                .filter(|p| classify_import_path(p) != ImportKind::Image)
            {
                import_av_into_batch(job, p, &mut hashes, &mut issues, &mut first_service_err)
                    .await?;
                continue;
            }
        }
        let issue_path = input.clone();
        let permit = acquire_transcode_permit(job).await?;
        let prepared = job
            .blocking(
                move |job| -> Result<Result<Vec<u8>, RasterError>, ServiceError> {
                    let cancelled = || job.check_effect().is_err();
                    Ok(match input.as_deref() {
                        Some(path) => read_selected_for_import(path).and_then(|raw| {
                            raster::prepare_import_cancellable(&raw, &cancelled)
                                .map(|cow| cow.into_owned())
                        }),
                        None => raster::clipboard_png_for_import(&cancelled),
                    })
                },
            )
            .await;
        drop(permit);
        let prepared = prepared?;

        let bytes = match prepared {
            Ok(bytes) => bytes,
            Err(RasterError::Busy) => return Err(errors::busy().into()),
            Err(RasterError::Cancelled) => return Err(errors::unavailable().into()),
            Err(raster_err) => {
                issues.push(ImportIssue::from_raster(&raster_err, issue_path.as_deref()));
                if first_raster_err.is_none() {
                    first_raster_err = Some(raster_err);
                }
                continue;
            }
        };

        // Published blobs in `media/<prefix>/<sha1>.<ext>` are content-addressed and immutable
        // once written (`media_files.rs`); never unlink them on later placement refusal.
        let media = job
            .blocking(move |job| media_files::install(&job.project, &bytes, || job.check_effect()))
            .await?;
        let args = json!({
            "projectId": job.project.id,
            "hash": media.hash,
            "ext": media.ext,
            "mime": media.mime,
            "bytes": media.bytes,
            "width": media.width,
            "height": media.height,
            "source": media.source
        });
        let reply = job.call("media.register", args).await?;
        if reply.as_object().is_none_or(|object| !object.is_empty()) {
            return Err(errors::unavailable().into());
        }
        job.project
            .media
            .lock()
            .map_err(|_| errors::unavailable())?
            .insert(media.hash.clone(), media.clone());
        hashes.push(media.hash);
    }

    if hashes.is_empty() {
        if let Some(error) = first_service_err {
            return Err(batch_service_failure(error, &issues));
        }
        let first = first_raster_err.unwrap_or(RasterError::UnreadableFile);
        return Err(batch_failure(first, &issues));
    }
    Ok((hashes, issues))
}

async fn apply_target(
    job: &Arc<FileJob>,
    target: Target,
    hashes: &[String],
    single_only: bool,
) -> Result<Vec<Value>, ImportFailure> {
    let client = job
        .operation
        .client_id
        .as_deref()
        .ok_or_else(errors::invalid)?;
    let expected_nodes = if single_only { 1 } else { hashes.len() };
    let (op, args) = match target {
        Target::Replace(replace) => (
            "media.replace",
            json!({
                "projectId": job.project.id,
                "clientId": client,
                "actor": job.operation.grant.actor,
                "nodeId": replace.node_id,
                "fillIndex": replace.fill_index,
                "expectedHash": replace.expected_hash,
                "hash": hashes[0]
            }),
        ),
        Target::Fill { node_id } => (
            "media.fill",
            json!({
                "projectId": job.project.id,
                "clientId": client,
                "actor": job.operation.grant.actor,
                "nodeId": node_id,
                "hash": hashes[0]
            }),
        ),
        Target::Place { at } => {
            let mut args = json!({
                "projectId": job.project.id,
                "clientId": client,
                "actor": job.operation.grant.actor,
                "hashes": hashes
            });
            if let Some(at) = at {
                args["at"] = json!({ "x": at.x, "y": at.y });
            }
            ("media.place", args)
        }
    };
    let reply = job.call(op, args).await?;
    let ids = reply
        .get("nodeIds")
        .and_then(Value::as_array)
        .filter(|ids| ids.len() == expected_nodes)
        .cloned()
        .ok_or_else(errors::unavailable)?;
    for id in &ids {
        validation::id(id.as_str().ok_or_else(errors::unavailable)?)?;
    }
    Ok(ids)
}
