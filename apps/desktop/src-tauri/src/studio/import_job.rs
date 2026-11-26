//! Validated media import, registration, and optional canvas placement.
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};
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
    pub(crate) node_id: String,
    pub(crate) fill_index: u64,
    pub(crate) expected_hash: String,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Point {
    pub(crate) x: f64,
    pub(crate) y: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportedTimelineAsset {
    hash: String,
    ext: String,
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_ms: Option<u64>,
}

pub(crate) enum Target {
    Timeline,
    Place { at: Option<Point> },
    Replace(Replacement),
    Fill { node_id: String },
}

pub(super) async fn import(
    job: Arc<FileJob>,
    paths: Option<Vec<PathBuf>>,
    target: Target,
) -> ImportOutcome {
    job.check().await?;
    let single_only = matches!(target, Target::Replace(_) | Target::Fill { .. });
    let inputs = collect_inputs(&job, paths, single_only).await?;
    let (hashes, issues) = prepare_and_register(&job, inputs, &target).await?;
    let assets = matches!(target, Target::Timeline)
        .then(|| timeline_assets(&job, &hashes))
        .transpose()?;
    let ids = apply_target(&job, target, &hashes).await?;
    job.check().await?;
    let mut payload = json!({ "kind": "import", "hashes": hashes, "nodeIds": ids });
    if let Some(assets) = assets {
        payload["assets"] = json!(assets);
    }
    if !issues.is_empty() {
        payload["skipped"] = serde_json::to_value(issues).unwrap_or_else(|_| json!([]));
    }
    Ok(payload)
}

fn timeline_assets(
    job: &FileJob,
    hashes: &[String],
) -> Result<Vec<ImportedTimelineAsset>, ServiceError> {
    let records = job
        .project
        .media
        .lock()
        .map_err(|_| errors::unavailable())?;
    hashes
        .iter()
        .map(|hash| {
            let media = records.get(hash).ok_or_else(errors::unavailable)?;
            Ok(ImportedTimelineAsset {
                hash: hash.clone(),
                ext: media.ext.clone(),
                kind: media.resolved_kind().as_str(),
                duration_ms: media.duration_ms,
            })
        })
        .collect()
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
    target: &Target,
) -> Result<(Vec<String>, Vec<ImportIssue>), ImportFailure> {
    let mut hashes = Vec::new();
    let mut issues = Vec::new();
    let mut first_raster_err: Option<RasterError> = None;
    let mut first_service_err: Option<ServiceError> = None;

    for input in inputs {
        if matches!(target, Target::Place { .. } | Target::Timeline) {
            if let Some(p) = input
                .as_deref()
                .filter(|p| classify_import_path(p) != ImportKind::Image)
            {
                import_av_into_batch(
                    job,
                    p,
                    matches!(target, Target::Timeline),
                    &mut hashes,
                    &mut issues,
                    &mut first_service_err,
                )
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
            "projectId": job.project.id, "hash": media.hash, "ext": media.ext,
            "mime": media.mime, "bytes": media.bytes, "width": media.width,
            "height": media.height, "source": media.source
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
) -> Result<Vec<Value>, ImportFailure> {
    let client = job
        .operation
        .client_id
        .as_deref()
        .ok_or_else(errors::invalid)?;
    let expected_nodes = if matches!(target, Target::Place { .. }) {
        hashes.len()
    } else {
        1
    };
    let (op, args) = match target {
        Target::Timeline => return Ok(Vec::new()),
        Target::Replace(replace) => (
            "media.replace",
            json!({
                "projectId": job.project.id, "clientId": client, "actor": job.operation.grant.actor,
                "nodeId": replace.node_id, "fillIndex": replace.fill_index,
                "expectedHash": replace.expected_hash, "hash": hashes[0]
            }),
        ),
        Target::Fill { node_id } => (
            "media.fill",
            json!({
                "projectId": job.project.id, "clientId": client,
                "actor": job.operation.grant.actor, "nodeId": node_id, "hash": hashes[0]
            }),
        ),
        Target::Place { at } => {
            let mut args = json!({
                "projectId": job.project.id, "clientId": client,
                "actor": job.operation.grant.actor, "hashes": hashes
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
