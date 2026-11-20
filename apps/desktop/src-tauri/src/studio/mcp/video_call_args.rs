//! Pure argument parsing, media hash lookup, and `exec-media frame` execution for `Kind::Video` MCP tools.
use std::path::Path;
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use super::super::route::HOST_ID_MAX;
use crate::studio::{
    file_io,
    host::{errors as host_errors, CallFailure},
    manifest::{sha1_hex, Media, MediaKind},
    mcp::host_call::Failure,
    media_registry::MAX_FILE_BYTES,
    state::StudioState,
    video::{
        commands::media::probe_file,
        helper::{resolve_helper_binary, run_helper, HelperConfig, HelperMode},
        job::cancel::CancelToken,
    },
};

const FRAME_MAX_WIDTH: u64 = 1_920;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum FrameAt {
    First,
    Last,
    Ms(u64),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct FrameArgs {
    pub(super) node: String,
    pub(super) at: FrameAt,
    pub(super) near: Option<String>,
}

fn valid_node_id(args: &Map<String, Value>, key: &str) -> Result<Option<String>, ServiceError> {
    match args.get(key) {
        None => Ok(None),
        Some(Value::String(value)) if !value.is_empty() && value.len() <= HOST_ID_MAX => {
            Ok(Some(value.clone()))
        }
        Some(_) => Err(host_errors::invalid()),
    }
}

pub(super) fn parse_probe_node(args: &Map<String, Value>) -> Result<String, ServiceError> {
    valid_node_id(args, "node")?.ok_or_else(host_errors::invalid)
}

pub(super) fn parse_frame_args(args: &Map<String, Value>) -> Result<FrameArgs, ServiceError> {
    let node = valid_node_id(args, "node")?.ok_or_else(host_errors::invalid)?;
    let near = valid_node_id(args, "near")?;
    let at = match args.get("at") {
        Some(Value::String(s)) if s == "first" => FrameAt::First,
        Some(Value::String(s)) if s == "last" => FrameAt::Last,
        Some(Value::Number(num)) => {
            if num.is_f64() && num.as_u64().is_none() {
                return Err(host_errors::invalid());
            }
            let ms = num.as_u64().ok_or_else(host_errors::invalid)?;
            FrameAt::Ms(ms)
        }
        _ => return Err(host_errors::invalid()),
    };
    Ok(FrameArgs { node, at, near })
}

pub(in crate::studio::mcp) fn check_write_allowed(read_only: bool) -> Result<(), ServiceError> {
    if read_only {
        return Err(ServiceError::new(
            "not_allowed",
            "This canvas is read only.",
            false,
        ));
    }
    Ok(())
}

pub(super) const NEAR_GAP: f64 = 48.0;

#[cfg(unix)]
fn create_private_dir(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    std::fs::DirBuilder::new().mode(0o700).create(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
}

#[cfg(not(unix))]
fn create_private_dir(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir(path)
}

pub(super) struct TempOutDir(std::path::PathBuf);

impl TempOutDir {
    pub(super) fn create(app_data_dir: &Path) -> Result<Self, ServiceError> {
        let parent = app_data_dir.join("video-tmp");
        std::fs::create_dir_all(&parent).map_err(|_| host_errors::unavailable())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&parent, std::fs::Permissions::from_mode(0o700));
        }
        let out_dir = parent.join(format!("frame-out-{}", uuid::Uuid::new_v4()));
        create_private_dir(&out_dir).map_err(|_| host_errors::unavailable())?;
        Ok(Self(out_dir))
    }

    pub(super) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempOutDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn locate_node<'a>(described: &'a Value, node_id: &str) -> Option<&'a Value> {
    let list_hit = described["nodes"]
        .as_array()
        .and_then(|ns| ns.iter().find(|n| n["id"].as_str() == Some(node_id)));
    let node =
        list_hit.or_else(|| (described["id"].as_str() == Some(node_id)).then_some(described))?;
    (node["removed"].as_bool() != Some(true) && node.get("error").is_none()).then_some(node)
}

fn parse_hash_token(raw: &str) -> Option<&str> {
    if sha1_hex(raw) {
        return Some(raw);
    }
    if let Some(rest) = raw.strip_prefix("derived:") {
        let (hash, _) = rest.split_once('/')?;
        return sha1_hex(hash).then_some(hash);
    }
    let (stem, _) = raw.rsplit('/').next()?.split_once('.')?;
    sha1_hex(stem).then_some(stem)
}

pub(super) fn map_get_node_failure(failure: CallFailure) -> Failure {
    if failure.error.code == "invalid_arguments"
        && failure
            .error
            .message
            .starts_with("A node id was not found on this page")
    {
        ServiceError::new("not_found", "That canvas item was not found.", false).into()
    } else {
        Failure::Late(failure)
    }
}

pub(super) fn extract_near_placement(described: &Value, near_id: &str) -> Option<(f64, f64)> {
    let node = locate_node(described, near_id)?;
    let (x, y, width) = (
        node["x"].as_f64()?,
        node["y"].as_f64()?,
        node["width"].as_f64()?,
    );
    if !x.is_finite() || !y.is_finite() || !width.is_finite() || width < 0.0 {
        return None;
    }
    let at_x = x + width + NEAR_GAP;
    at_x.is_finite().then_some((at_x, y))
}

pub(super) fn build_frame_place_args(
    project_id: &str,
    client_id: String,
    actor: &str,
    hash: String,
    at: Option<(f64, f64)>,
) -> Value {
    let mut args = json!({
        "projectId": project_id,
        "clientId": client_id,
        "actor": actor,
        "hashes": [hash],
    });
    if let Some((x, y)) = at {
        args["at"] = json!({ "x": x, "y": y });
    }
    args
}

pub(super) fn extract_node_media_hash(described: &Value, node_id: &str) -> Option<String> {
    let node = locate_node(described, node_id)?;
    let direct = node["media"]["hash"].as_str().and_then(parse_hash_token);
    let listed = node["media"].as_array().and_then(|items| {
        items
            .iter()
            .find_map(|v| v.as_str().and_then(parse_hash_token))
    });
    let filled = node["fills"].as_array().and_then(|fills| {
        fills
            .iter()
            .find_map(|f| f["imageHash"].as_str().and_then(parse_hash_token))
    });
    direct.or(listed).or(filled).map(str::to_owned)
}

pub(super) async fn extract_frame_png(
    state: &Arc<StudioState>,
    blob_path: &Path,
    at: &FrameAt,
) -> Result<Vec<u8>, ServiceError> {
    let executable = resolve_helper_binary().map_err(|_| host_errors::unavailable())?;
    let parent = blob_path.parent().ok_or_else(host_errors::unavailable)?;
    let out_dir = TempOutDir::create(&state.app_data_dir)?;
    let out_file = out_dir.path().join("frame.png");
    let mut request = json!({
        "v": 1,
        "roots": [parent.to_string_lossy()],
        "outDir": out_dir.path().to_string_lossy(),
        "path": blob_path.to_string_lossy(),
        "out": out_file.to_string_lossy(),
        "maxWidth": FRAME_MAX_WIDTH,
    });
    match at {
        FrameAt::First => request["at"] = json!("first"),
        FrameAt::Last => request["at"] = json!("last"),
        FrameAt::Ms(ms) => request["atMs"] = json!(ms),
    }
    let config = HelperConfig::new(executable, state.app_data_dir.clone());
    let job_id = format!("frame-{}", uuid::Uuid::new_v4());
    run_helper(
        &config,
        &job_id,
        HelperMode::Frame,
        request,
        CancelToken::new(),
        |_| {},
    )
    .await
    .map_err(|_| host_errors::unavailable())?;
    file_io::read(out_dir.path(), Path::new("frame.png"), MAX_FILE_BYTES)
}

pub(super) struct ProbeSummary {
    pub(super) kind: MediaKind,
    pub(super) duration_ms: u64,
    pub(super) width: u64,
    pub(super) height: u64,
    pub(super) fps: Option<f64>,
    pub(super) has_audio: bool,
    pub(super) codec: Option<String>,
}

pub(super) async fn resolve_probe_facts(
    state: &Arc<StudioState>,
    media: &Media,
    blob_path: &Path,
) -> Result<ProbeSummary, ServiceError> {
    if media.duration_ms.is_some() && media.codec.is_some() {
        let kind = media.resolved_kind();
        return Ok(ProbeSummary {
            kind,
            duration_ms: media.duration_ms.unwrap_or(0),
            width: media.width,
            height: media.height,
            fps: media.fps,
            has_audio: media.has_audio.unwrap_or(kind == MediaKind::Audio),
            codec: media.codec.clone(),
        });
    }
    let parent = blob_path.parent().ok_or_else(host_errors::unavailable)?;
    let facts = probe_file(
        &state.app_data_dir,
        parent,
        blob_path,
        media.bytes,
        CancelToken::new(),
    )
    .await
    .map_err(|_| host_errors::unavailable())?;
    Ok(ProbeSummary {
        kind: facts.kind,
        duration_ms: facts.duration_ms,
        width: facts.width,
        height: facts.height,
        fps: facts.fps,
        has_audio: facts.has_audio,
        codec: facts.vcodec.or(facts.acodec),
    })
}
