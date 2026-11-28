//! Shared MCP discovery, generation admission, and status for Canvas and video.
use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_daemon::wire::WireToolContext;
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ToolOutcome, ToolOutput};
use serde_json::{json, Map, Value};

use super::authority_call::Recheck;
use super::host_call::{finalize, open_for_surface, sign_in, verify_run, Failure};
use crate::studio::{
    deadline::Deadline,
    generation::{
        begin_and_spawn, canvas_default, catalog_for_kind_picker_refresh, saved_for_kind,
        wait_status, BeginInput, Capability, Start,
    },
    host::errors as host_errors,
    state::StudioState,
};

const REQUEST_KEYS: [&str; 10] = [
    "prompt", "count", "model", "params", "refs", "mode", "target", "near", "group", "at",
];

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
        "canvas_models" | "video_models" => {
            models(
                state,
                session,
                context,
                args,
                deadline,
                epoch,
                slot,
                tool == "video_models",
            )
            .await
        }
        "canvas_generate_image" | "video_generate_audio" | "video_generate" => {
            generate(state, session, context, tool, args, deadline, epoch, slot).await
        }
        "canvas_generation_status" | "video_generation_status" => {
            status(
                state,
                session,
                context,
                args,
                deadline,
                epoch,
                slot,
                tool == "video_generation_status",
            )
            .await
        }
        _ => Err(host_errors::invalid().into()),
    }
}

#[allow(clippy::too_many_arguments)]
async fn models(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
    is_video: bool,
) -> Result<ToolOutput, Failure> {
    let kind = generation_audio_call::models_kind_from(args, is_video)?;
    let saved_and_chips = if args.contains_key("canvas") {
        let opened = open_for_surface(
            state, session, context, args, deadline, epoch, slot, is_video,
        )
        .await?;
        Some(saved_for_kind(state, &opened.project, kind, deadline).await?)
    } else {
        None
    };
    let catalog = catalog_for_kind_picker_refresh(state, kind, epoch, deadline, false).await?;
    let default = saved_and_chips
        .as_ref()
        .map_or(Value::Null, |(saved, _)| canvas_default(&catalog, saved));
    let current = generation_audio_call::current_for_canvas(
        &catalog,
        saved_and_chips.as_ref().map(|(s, _)| s),
        saved_and_chips.as_ref().map(|(_, c)| c),
    );
    let mut out = public_models(catalog, default)?;
    if let Some(obj) = out.as_object_mut() {
        obj.insert("current".into(), current);
    }
    Ok(ToolOutput::from(out))
}

pub(super) fn public_models(mut catalog: Value, default: Value) -> Result<Value, ServiceError> {
    let object = catalog
        .as_object_mut()
        .ok_or_else(host_errors::unavailable)?;
    if let Some(models) = object.get_mut("models").and_then(Value::as_array_mut) {
        let has_priced = models.iter().any(|model| {
            model
                .get("price")
                .and_then(|price| price.get("estimate"))
                .and_then(Value::as_str)
                .is_some_and(|estimate| estimate != "unavailable")
        });
        let mut seen = std::collections::BTreeSet::new();
        models.retain(|model| {
            let Some(reference) = model.get("ref").and_then(Value::as_str) else {
                return false;
            };
            let unavailable = has_priced
                && model
                    .get("price")
                    .and_then(|price| price.get("estimate"))
                    .and_then(Value::as_str)
                    == Some("unavailable");
            !unavailable && seen.insert(reference.to_owned())
        });
    }
    object.insert("canvasDefault".into(), default);
    Ok(catalog)
}

pub(super) fn public_begin(reply: &Value) -> Value {
    let mut out = json!({
        "generation": reply["generationId"],
        "placeholders": reply["placeholders"],
        "filled": reply.get("filled").cloned().unwrap_or_else(|| json!([])),
    });
    for key in ["clip", "assets"] {
        if let Some(value) = reply.get(key) {
            out[key] = value.clone();
        }
    }
    out
}

/// The wire request exactly as declared by the descriptor; native validation owns the bounds.
pub(super) fn request_from(args: &Map<String, Value>) -> Value {
    Value::Object(
        REQUEST_KEYS
            .iter()
            .filter_map(|key| {
                args.get(*key)
                    .map(|value| ((*key).to_owned(), value.clone()))
            })
            .collect(),
    )
}

#[allow(clippy::too_many_arguments)]
async fn generate(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    tool: &str,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<ToolOutput, Failure> {
    let wire_request = match tool {
        "canvas_generate_image" => request_from(args),
        "video_generate_audio" => generation_audio_call::audio_request_from(args)?,
        "video_generate" => generation_project_call::project_request_from(args)?,
        _ => return Err(host_errors::invalid().into()),
    };
    let opened = open_for_surface(
        state,
        session,
        context,
        args,
        deadline,
        epoch,
        slot,
        tool != "canvas_generate_image",
    )
    .await?;
    let capability = match opened.authority.run_id.clone() {
        Some(run_id) => {
            verify_run(&opened.project, &run_id, &opened.authority)?;
            Capability::Run { run_id }
        }
        None => Capability::Person {
            client_id: opened.client_id.clone(),
        },
    };
    let lease = Arc::new(opened.lease);
    let checked = opened.recheck;
    let recheck: Recheck = Arc::new(move |deadline| {
        let lease = lease.clone();
        let checked = checked(deadline);
        Box::pin(async move {
            let _lease = lease;
            checked.await
        })
    });
    let reply = begin_and_spawn(
        state,
        BeginInput {
            project: opened.project,
            grant: opened.grant,
            capability,
            start: Start::Fresh(wire_request),
            recheck: Some(recheck),
            deadline,
        },
    )
    .await?;
    Ok(ToolOutput::from(public_begin(&reply)))
}
pub(super) fn wait_seconds(args: &Map<String, Value>, deadline: Deadline, now: Instant) -> u64 {
    let asked = args.get("wait_s").and_then(Value::as_f64).unwrap_or(0.0);
    let room = deadline
        .0
        .saturating_duration_since(now)
        .saturating_sub(Duration::from_secs(1))
        .as_secs();
    (asked.clamp(0.0, 25.0) as u64).min(room)
}
#[allow(clippy::too_many_arguments)]
async fn status(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
    is_video: bool,
) -> Result<ToolOutput, Failure> {
    let id = args
        .get("generation")
        .and_then(Value::as_str)
        .ok_or_else(host_errors::invalid)?;
    let opened = open_for_surface(
        state, session, context, args, deadline, epoch, slot, is_video,
    )
    .await?;
    let wait = wait_seconds(args, deadline, Instant::now());
    let status = wait_status(state, &opened.project, id, Some(wait), deadline).await?;
    Ok(ToolOutput::from(public_status(status)))
}
#[path = "generation_audio_call.rs"]
mod generation_audio_call;
pub(super) use generation_audio_call::public_status;
#[cfg(test)]
#[path = "generation_audio_tests.rs"]
mod audio_tests;
#[cfg(test)]
#[path = "generation_done_tests.rs"]
mod done_tests;
#[path = "generation_project_call.rs"]
mod generation_project_call;
#[cfg(test)]
#[path = "generation_project_tests.rs"]
mod project_tests;
#[cfg(test)]
#[path = "generation_call_tests.rs"]
mod tests;
