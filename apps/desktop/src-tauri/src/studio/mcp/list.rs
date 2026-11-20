//! Native Canvas inventory. Default callers see the existing saved list.
use std::sync::Arc;

use exec_daemon::wire::{WireToolContext, WireToolPrincipal};
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::canvas::ListArgs;
use serde_json::{json, Map, Value};

use super::{
    authority_call::{recheck_worktrees, worktrees, Recheck},
    discovery,
};
use crate::studio::{
    deadline::Deadline, files::Root, host::errors as host_errors, state::StudioState,
};

pub(super) async fn run(
    state: &Arc<StudioState>,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<Value, ServiceError> {
    let args = ListArgs::parse(args).ok_or_else(host_errors::invalid)?;
    let owned = worktrees(state, &context.call_id, deadline, epoch).await?;
    *slot = Some(recheck_worktrees(state, context.call_id.clone(), epoch));
    // Canvas principals can only see their granted project.
    let only = match &context.principal {
        WireToolPrincipal::Canvas { project_id, .. } => Some(project_id.as_str()),
        _ => None,
    };
    if args.include_drafts && !owned.allow_drafts {
        return Err(not_allowed());
    }
    let mut found =
        discovery::scan(state, &owned.worktrees, only, args.include_drafts, deadline).await?;
    if args.include_drafts {
        found.sort_by(|a, b| {
            a.entry["projectId"]
                .as_str()
                .cmp(&b.entry["projectId"].as_str())
        });
    }
    if let Some(cursor) = args.cursor {
        found.retain(|item| {
            item.entry["projectId"]
                .as_str()
                .is_some_and(|id| id > cursor)
        });
    }
    let result = project(found, &args)?;
    let latest = worktrees(state, &context.call_id, deadline, epoch).await?;
    if args.include_drafts && !latest.allow_drafts {
        return Err(not_allowed());
    }
    if latest.worktrees != owned.worktrees {
        return Err(host_errors::unavailable());
    }
    Ok(result)
}

fn not_allowed() -> ServiceError {
    ServiceError::new(
        "not_allowed",
        "This session cannot access private Canvas drafts.",
        false,
    )
}

fn project(found: Vec<discovery::Found>, args: &ListArgs<'_>) -> Result<Value, ServiceError> {
    // The same metadata is used in structured and text results on the MCP wire.
    const MAX_LIST_BYTES: usize = 192 * 1024;
    let limit = if args.include_drafts {
        args.limit.unwrap_or(25)
    } else {
        discovery::MAX_CANVASES
    };
    let mut rows: Vec<Value> = Vec::new();
    let mut next_cursor = Value::Null;
    let mut bytes = 0;
    for item in found {
        let mut row = json!({
            "canvas": item.entry["projectId"], "title": item.entry["title"], "slug": item.entry["slug"],
            "folder": discovery::folder(&item.entry, item.root), "worktree": item.worktree,
            "pages": discovery::pages(&item.entry),
        });
        if args.include_drafts {
            row["draft"] = json!(item.root == Root::Drafts);
        }
        let size = serde_json::to_vec(&row)
            .map_err(|_| host_errors::unavailable())?
            .len()
            + 1;
        if rows.len() == limit || bytes + size > MAX_LIST_BYTES {
            if !args.include_drafts || rows.is_empty() {
                return Err(host_errors::too_large());
            }
            next_cursor = rows.last().map_or(Value::Null, |row| row["canvas"].clone());
            break;
        }
        bytes += size;
        rows.push(row);
    }
    let mut result = json!({"canvases": rows});
    if args.include_drafts {
        result["nextCursor"] = next_cursor;
    }
    Ok(result)
}
