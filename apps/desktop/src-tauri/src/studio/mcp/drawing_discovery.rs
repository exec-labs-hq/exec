//! Discovery uses the same retained native capability as the action it advertises.
use std::sync::Arc;

use exec_daemon::wire::WireToolContext;
use exec_mcp_protocol::tool::ToolOutput;
use serde_json::{json, Map, Value};

use super::{
    authority_call::{recheck_worktrees, worktrees, Recheck},
    host_call::{open_canvas, shape, Failure},
    route::{Call, Plan},
};
use crate::studio::{deadline::Deadline, host::errors, state::StudioState};

#[allow(clippy::too_many_arguments)]
pub(super) async fn discover(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
    plan: &Plan,
) -> Result<ToolOutput, Failure> {
    let Call::Tool { tool, args: input } = &plan.call else {
        return Err(errors::invalid().into());
    };
    let listing = worktrees(state, &context.call_id, deadline, epoch).await?;
    *slot = Some(recheck_worktrees(state, context.call_id.clone(), epoch));
    let opened = if args.contains_key("canvas") {
        Some(open_canvas(state, session, context, args, deadline, epoch, slot).await?)
    } else {
        None
    };
    if let Some(document) = &opened {
        (document.recheck)(deadline).await?;
    }
    let flags = listing.drawing;
    let value = state
        .host
        .call(
            epoch,
            "tool.discover",
            json!({
                "tool": tool, "args": input,
                "allowDrawing": flags.as_ref().is_some_and(|flags| flags.reads),
                "allowDrawingWrites": flags.as_ref().is_some_and(|flags| flags.writes),
                "allowDrawingHistory": flags.as_ref().is_some_and(|flags| flags.history),
            }),
            deadline,
        )
        .await?;
    let latest = worktrees(state, &context.call_id, deadline, epoch).await?;
    if flags != latest.drawing || listing.worktrees != latest.worktrees {
        return Err(errors::unavailable().into());
    }
    if let Some(document) = &opened {
        (document.recheck)(deadline).await?;
    }
    shape(plan, value).map_err(|error| Failure::Late(error.into()))
}
