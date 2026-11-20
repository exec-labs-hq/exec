//! Native Canvas inventory. Default callers see the existing saved list.
use std::sync::Arc;

use exec_daemon::wire::{WireToolContext, WireToolPrincipal};
use exec_domain::reliability::ServiceError;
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
    let options = ListOptions::parse(args)?;
    let owned = worktrees(state, &context.call_id, deadline, epoch).await?;
    *slot = Some(recheck_worktrees(state, context.call_id.clone(), epoch)); // authority obtained
                                                                            // Canvas principals see exactly their granted project, never a sibling canvas.
    let only = match &context.principal {
        WireToolPrincipal::Canvas { project_id, .. } => Some(project_id.as_str()),
        _ => None,
    };
    if options.drafts && !owned.allow_drafts {
        return Err(not_allowed());
    }
    let mut found =
        discovery::scan(state, &owned.worktrees, only, options.drafts, deadline).await?;
    if options.drafts {
        found.sort_by(|a, b| {
            a.entry["projectId"]
                .as_str()
                .cmp(&b.entry["projectId"].as_str())
        });
    }
    if let Some(cursor) = &options.cursor {
        found.retain(|item| {
            item.entry["projectId"]
                .as_str()
                .is_some_and(|id| id > cursor.as_str())
        });
    }
    let result = project(found, &options)?;
    let latest = worktrees(state, &context.call_id, deadline, epoch).await?;
    if options.drafts && !latest.allow_drafts {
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

fn project(found: Vec<discovery::Found>, options: &ListOptions) -> Result<Value, ServiceError> {
    // The same metadata is used in structured and text results on the MCP wire.
    const MAX_LIST_BYTES: usize = 192 * 1024;
    let mut rows: Vec<Value> = Vec::new();
    let mut next_cursor = Value::Null;
    let mut bytes = 0;
    for item in found {
        let mut row = json!({
            "canvas": item.entry["projectId"], "title": item.entry["title"], "slug": item.entry["slug"],
            "folder": discovery::folder(&item.entry, item.root), "worktree": item.worktree,
            "pages": discovery::pages(&item.entry),
        });
        if options.drafts {
            row["draft"] = json!(item.root == Root::Drafts);
        }
        let size = serde_json::to_vec(&row)
            .map_err(|_| host_errors::unavailable())?
            .len()
            + 1;
        if rows.len() == options.limit || bytes + size > MAX_LIST_BYTES {
            if !options.drafts || rows.is_empty() {
                return Err(host_errors::too_large());
            }
            next_cursor = rows.last().map_or(Value::Null, |row| row["canvas"].clone());
            break;
        }
        bytes += size;
        rows.push(row);
    }
    let mut result = json!({"canvases": rows});
    if options.drafts {
        result["nextCursor"] = next_cursor;
    }
    Ok(result)
}

struct ListOptions {
    drafts: bool,
    cursor: Option<String>,
    limit: usize,
}

impl ListOptions {
    fn parse(args: &Map<String, Value>) -> Result<Self, ServiceError> {
        let drafts = match args.get("include_drafts") {
            None => false,
            Some(Value::Bool(value)) => *value,
            _ => return Err(host_errors::invalid()),
        };
        if !drafts && (args.contains_key("cursor") || args.contains_key("limit")) {
            return Err(host_errors::invalid());
        }
        let cursor = match args.get("cursor") {
            None => None,
            Some(Value::String(id)) if crate::studio::manifest::project_id(id) => Some(id.clone()),
            _ => return Err(host_errors::invalid()),
        };
        let limit = match args.get("limit") {
            None => {
                if drafts {
                    25
                } else {
                    discovery::MAX_CANVASES
                }
            }
            Some(value) => value
                .as_u64()
                .filter(|n| (1..=50).contains(n))
                .ok_or_else(host_errors::invalid)? as usize,
        };
        Ok(Self {
            drafts,
            cursor,
            limit,
        })
    }
}
