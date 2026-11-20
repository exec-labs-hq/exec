//! Native `Kind::Video` MCP tools: `canvas_media_probe` and `canvas_media_frame`.
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_daemon::wire::WireToolContext;
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ToolOutcome, ToolOutput};
use serde_json::{json, Map, Value};

#[path = "video_call_args.rs"]
mod args;
#[path = "video_transcribe.rs"]
mod transcribe;
use args::{
    build_frame_place_args, check_write_allowed, extract_frame_png, extract_near_placement,
    extract_node_media_hash, map_get_node_failure, parse_frame_args, parse_probe_node,
    resolve_probe_facts,
};
#[cfg(test)]
use args::{FrameAt, TempOutDir, NEAR_GAP};

use super::authority_call::Recheck;
use super::host_call::{finalize, open_canvas, sign_in, verify_run, Failure};
use crate::studio::{
    commands::call_checked,
    deadline::Deadline,
    host::errors as host_errors,
    manifest::{Media, MediaKind},
    media_files,
    state::StudioState,
    video::derive::{derived_root, recipe_status, DeriveRecipe, DeriveState},
};

const PROBE_DEADLINE: Duration = Duration::from_secs(15);
const FRAME_DEADLINE: Duration = Duration::from_secs(20);
const TRANSCRIBE_DEADLINE: Duration = Duration::from_secs(15);
const MOTION_CHECK_DEADLINE: Duration = Duration::from_secs(60);

pub(super) async fn run(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    tool: &str,
    args: Map<String, Value>,
    deadline: Deadline,
) -> ToolOutcome {
    let epoch = state.auth.transition_epoch();
    let mut recheck: Option<Recheck> = None;
    let result = execute(
        state,
        session,
        context,
        tool,
        &args,
        deadline,
        epoch,
        &mut recheck,
    )
    .await;
    finalize(result, deadline, recheck).await
}

#[allow(clippy::too_many_arguments)]
async fn execute(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    tool: &str,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<ToolOutput, Failure> {
    sign_in(state, epoch).await?;
    match tool {
        "canvas_media_probe" => {
            let cap = Deadline(deadline.0.min(Instant::now() + PROBE_DEADLINE));
            probe(state, session, context, args, cap, epoch, slot).await
        }
        "canvas_media_frame" => {
            let cap = Deadline(deadline.0.min(Instant::now() + FRAME_DEADLINE));
            frame(state, session, context, args, cap, epoch, slot).await
        }
        "canvas_media_transcribe" => {
            let cap = Deadline(deadline.0.min(Instant::now() + TRANSCRIBE_DEADLINE));
            transcribe::transcribe(state, session, context, args, cap, epoch, slot).await
        }
        "canvas_motion_check" => {
            let cap = Deadline(deadline.0.min(Instant::now() + MOTION_CHECK_DEADLINE));
            super::video_motion_check::run_motion_check(
                state, session, context, args, cap, epoch, slot,
            )
            .await
        }
        _ => Err(host_errors::invalid().into()),
    }
}

async fn fetch_canvas_node(
    state: &Arc<StudioState>,
    opened: &super::host_call::Opened,
    node_id: &str,
    deadline: Deadline,
) -> Result<Value, Failure> {
    let envelope = json!({
        "projectId": opened.project.id,
        "tool": "get_node",
        "args": { "id": node_id, "depth": 0 },
        "actor": opened.authority.actor,
        "expect": "read",
    });
    call_checked(
        state,
        &opened.project,
        "tool.call",
        envelope,
        deadline,
        |d| (opened.recheck)(d),
    )
    .await
    .map_err(map_get_node_failure)
}

async fn describe_media_hash(
    state: &Arc<StudioState>,
    opened: &super::host_call::Opened,
    node_id: &str,
    deadline: Deadline,
) -> Result<String, Failure> {
    let described = fetch_canvas_node(state, opened, node_id, deadline).await?;
    extract_node_media_hash(&described, node_id).ok_or_else(|| {
        ServiceError::new("not_found", "That media item was not found.", false).into()
    })
}

pub(super) async fn resolve_project_media(
    state: &Arc<StudioState>,
    opened: &super::host_call::Opened,
    hash: &str,
    deadline: Deadline,
) -> Result<(Media, PathBuf), Failure> {
    let media = opened
        .project
        .media
        .lock()
        .map_err(|_| host_errors::unavailable())?
        .get(hash)
        .cloned()
        .ok_or_else(|| ServiceError::new("not_found", "That media item was not found.", false))?;
    let registry = state.media.clone();
    let project = opened.project.clone();
    let hash_for_path = hash.to_owned();
    let ext = media.ext.clone();
    let blob_path = state
        .blocking(deadline, Duration::from_secs(5), move || {
            registry.resolve_media_path(&project, &hash_for_path, &ext)
        })
        .await?;
    Ok((media, blob_path))
}

async fn probe(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<ToolOutput, Failure> {
    let node_id = parse_probe_node(args)?;
    let opened = open_canvas(state, session, context, args, deadline, epoch, slot).await?;
    let hash = describe_media_hash(state, &opened, &node_id, deadline).await?;
    let (media, blob_path) = resolve_project_media(state, &opened, &hash, deadline).await?;

    let summary = resolve_probe_facts(state, &media, &blob_path).await?;
    let proxy_ready = recipe_status(
        &derived_root(&opened.project.directory),
        &hash,
        DeriveRecipe::ProxyV1,
    ) == DeriveState::Ready;
    (opened.recheck)(deadline).await?;
    Ok(ToolOutput::from(json!({
        "kind": summary.kind.as_str(),
        "duration_ms": summary.duration_ms,
        "width": summary.width,
        "height": summary.height,
        "fps": summary.fps,
        "has_audio": summary.has_audio,
        "codec": summary.codec,
        "size_bytes": media.bytes,
        "proxy_ready": proxy_ready,
    })))
}

async fn frame(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<ToolOutput, Failure> {
    let parsed = parse_frame_args(args)?;
    let opened = open_canvas(state, session, context, args, deadline, epoch, slot).await?;
    check_write_allowed(opened.grant.read_only)?;
    if let Some(run_id) = opened.authority.run_id.as_deref() {
        verify_run(&opened.project, run_id, &opened.authority)?;
    }
    let hash = describe_media_hash(state, &opened, &parsed.node, deadline).await?;
    let near_at = match parsed.near.as_deref() {
        Some(near_id) => {
            let near_node = fetch_canvas_node(state, &opened, near_id, deadline).await?;
            Some(extract_near_placement(&near_node, near_id).ok_or_else(|| {
                ServiceError::new("not_found", "That canvas item was not found.", false)
            })?)
        }
        None => None,
    };
    let (media, blob_path) = resolve_project_media(state, &opened, &hash, deadline).await?;
    if media.resolved_kind() != MediaKind::Video {
        return Err(host_errors::invalid().into());
    }
    let png_bytes = extract_frame_png(state, &blob_path, &parsed.at).await?;
    let project_for_install = opened.project.clone();
    let installed = state
        .blocking(deadline, Duration::from_secs(10), move || {
            media_files::install_derived(&project_for_install, &png_bytes, || Ok(()))
        })
        .await?;

    let reg_args = json!({
        "projectId": opened.project.id,
        "hash": installed.hash,
        "kind": "image",
        "ext": installed.ext,
        "mime": installed.mime,
        "bytes": installed.bytes,
        "width": installed.width,
        "height": installed.height,
        "source": installed.source,
    });
    call_checked(
        state,
        &opened.project,
        "media.register",
        reg_args,
        deadline,
        |d| (opened.recheck)(d),
    )
    .await
    .map_err(Failure::Late)?;
    opened
        .project
        .media
        .lock()
        .map_err(|_| host_errors::unavailable())?
        .insert(installed.hash.clone(), installed.clone());

    let place_args = build_frame_place_args(
        &opened.project.id,
        opened.client_id.clone(),
        &opened.authority.actor,
        installed.hash,
        near_at,
    );
    let placed = call_checked(
        state,
        &opened.project,
        "media.place",
        place_args,
        deadline,
        |d| (opened.recheck)(d),
    )
    .await
    .map_err(Failure::Late)?;
    let node_id = placed
        .get("nodeIds")
        .and_then(Value::as_array)
        .and_then(|ids| ids.first())
        .and_then(Value::as_str)
        .ok_or_else(host_errors::unavailable)?;
    Ok(ToolOutput::from(json!({ "node": node_id })))
}

#[cfg(test)]
#[path = "video_call_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "transcribe_mcp_tests.rs"]
mod transcribe_tests;
