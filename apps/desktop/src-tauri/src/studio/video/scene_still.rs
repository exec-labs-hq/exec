//! The scene-still pipeline: begin on the Host (revision and frame validated against the same timeline state that
//! is compiled), one capture on the single heavy-job slot, a contained and size-limited read, an immutable
//! content-addressed install, and a commit on the Host that rechecks the scene's revision before it publishes the
//! media record and links the board. A stale request leaves no media record and no replacement still. The
//! content-addressed blob may be shared, so it is never deleted.
use std::collections::BTreeMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{
    helper::HelperConfig,
    helper_call::{run_capture_jobs, CaptureJobItem, CapturePageSpec, HeavyJobScope, StagedAsset},
    job::registry::JobRegistry,
};
use crate::studio::{deadline::Deadline, file_io, host::errors, media_files};

pub(crate) const STILL_WIDTH: u32 = 640;
const MAX_STILL_BYTES: usize = 8 * 1024 * 1024;

pub(crate) struct SceneStillRequest<'a> {
    pub(crate) config: &'a HelperConfig,
    pub(crate) jobs: &'a Arc<JobRegistry>,
    pub(crate) project_id: &'a str,
    pub(crate) project_directory: &'a Path,
    pub(crate) client_id: &'a str,
    pub(crate) actor: &'a str,
    pub(crate) local_epoch: u64,
    pub(crate) scene_id: &'a str,
    pub(crate) expected_revision: &'a str,
    pub(crate) at_f: u64,
    pub(crate) deadline: Deadline,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Look {
    html: String,
    width: u32,
    height: u32,
    fps: u32,
    assets: Vec<AssetRef>,
    #[serde(default)]
    asset_keys: BTreeMap<String, AssetRef>,
    #[serde(default)]
    needs_motion3d: bool,
}

#[derive(Deserialize)]
struct AssetRef {
    hash: String,
    ext: String,
}

pub(crate) fn scene_changed() -> ServiceError {
    ServiceError::new(
        "scene_changed",
        "This scene changed while its still was rendering. Select it again and render a new still.",
        false,
    )
}

fn stage(
    look: &Look,
    resolve: &impl Fn(&str, &str) -> Result<PathBuf, ServiceError>,
) -> Result<Vec<StagedAsset>, ServiceError> {
    let mut staged = Vec::new();
    for a in &look.assets {
        let path = resolve(&a.hash, &a.ext)?;
        staged.push(StagedAsset {
            key: format!("assets/{}.{}", a.hash, a.ext),
            path: path.clone(),
        });
        staged.push(StagedAsset {
            key: a.hash.clone(),
            path,
        });
    }
    for (key, a) in &look.asset_keys {
        staged.push(StagedAsset {
            key: key.clone(),
            path: resolve(&a.hash, &a.ext)?,
        });
    }
    Ok(staged)
}

/// `host` calls the Studio host for this project. `recheck` repeats the caller's project, client and authority
/// checks. `resolve` maps a project media reference to its file.
pub(crate) async fn render_scene_still<H, HF, R, RF>(
    req: SceneStillRequest<'_>,
    host: H,
    recheck: R,
    resolve: impl Fn(&str, &str) -> Result<PathBuf, ServiceError>,
) -> Result<Value, ServiceError>
where
    H: Fn(&'static str, Value) -> HF,
    HF: Future<Output = Result<Value, ServiceError>>,
    R: Fn() -> RF,
    RF: Future<Output = Result<(), ServiceError>>,
{
    let begun = host(
        "timeline.still_begin",
        json!({"projectId": req.project_id, "sceneId": req.scene_id, "expectedRevision": req.expected_revision, "atF": req.at_f}),
    )
    .await?;
    if begun["stale"].as_bool() != Some(false) {
        return Err(scene_changed());
    }
    let look: Look =
        serde_json::from_value(begun["look"].clone()).map_err(|_| errors::unavailable())?;
    let seconds = req.at_f as f64 / f64::from(look.fps.max(1));
    let page = CapturePageSpec {
        html: look.html.clone(),
        width: look.width,
        height: look.height,
        fps: look.fps,
        assets: stage(&look, &resolve)?,
        vendor_dir_override: None,
        needs_motion3d: look.needs_motion3d,
    };
    let mut config = req.config.clone();
    config.deadline_override = Some(req.deadline.remaining(Duration::from_secs(60))?);
    let scope = HeavyJobScope {
        local_epoch: Some(req.local_epoch),
        project_id: Some(req.project_id),
        run_id: None,
    };
    let captured = run_capture_jobs(
        &config,
        req.jobs,
        None,
        &format!("sstill_{}", uuid::Uuid::new_v4().simple()),
        scope,
        page,
        vec![CaptureJobItem::Frames {
            times: vec![seconds],
            out_dir_rel: "frames".into(),
            max_width: Some(STILL_WIDTH),
        }],
    )
    .await?;
    let (dir, name) = captured.sole_frame()?;
    let read = tokio::task::spawn_blocking(move || file_io::read(&dir, &name, MAX_STILL_BYTES));
    let png = tokio::time::timeout(req.deadline.remaining(Duration::from_secs(10))?, read)
        .await
        .map_err(|_| errors::timeout())?
        .map_err(|_| errors::unavailable())??;
    drop(captured);

    let directory = req.project_directory.to_owned();
    let installed = tokio::task::spawn_blocking(move || {
        media_files::install_derived_in(&directory, &png, || Ok(()))
    })
    .await
    .map_err(|_| errors::unavailable())??;

    recheck().await?;
    let done = host(
        "timeline.still_commit",
        json!({
            "projectId": req.project_id, "clientId": req.client_id, "actor": req.actor,
            "sceneId": req.scene_id, "expectedRevision": req.expected_revision, "atF": req.at_f,
            "hash": installed.hash, "ext": installed.ext, "mime": installed.mime, "bytes": installed.bytes,
            "width": installed.width, "height": installed.height, "source": installed.source,
        }),
    )
    .await?;
    if done["stale"].as_bool() != Some(false) {
        return Err(scene_changed());
    }
    recheck().await?;
    Ok(
        json!({"hash": installed.hash, "ext": installed.ext, "atF": req.at_f, "revision": req.expected_revision}),
    )
}
