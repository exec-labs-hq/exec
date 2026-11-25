//! Private draft access uses the existing retained Canvas call, with the managed scope ceiling.
use exec_domain::reliability::ServiceError;
use exec_mcp_hub::Principal;
use serde_json::{json, Value};

use super::owned_targets::{owned, refused, retained, Retained};
use crate::{dispatch::RequestContext, services::Services};

pub(super) fn allowed(services: &Services, call: &Retained, writes: bool) -> bool {
    matches!(call.record.principal, Principal::Conversation(_))
        && if writes {
            services.mcp.permits_canvas_extension(
                &call.record.principal,
                "canvas_open",
                &json!({"create":{"draft":true}}),
            )
        } else {
            services.mcp.permits_canvas_extension(
                &call.record.principal,
                "canvas_list",
                &json!({"include_drafts":true}),
            )
        }
}

pub(super) fn authorize(
    services: &Services,
    ctx: &RequestContext,
    call_id: &str,
    call: &Retained,
    worktree: Option<&str>,
    run_id: Option<&str>,
) -> Result<Value, ServiceError> {
    let Principal::Conversation(scope) = &call.record.principal else {
        return Err(refused());
    };
    let writes = !is_read_only(call.record.tool.as_str());
    if !allowed(services, call, writes)
        || run_id.is_some_and(|run| Some(run) != scope.run_id.as_deref())
    {
        return Err(refused());
    }
    let mut worktrees = owned(services, call, Some(&scope.thread_id))?;
    let target = worktrees
        .pop()
        .filter(|entry| {
            worktrees.is_empty()
                && entry.thread_id == scope.thread_id
                && entry.roots.len() == 1
                && entry.roots.first() == Some(&entry.path)
                && worktree.is_none_or(|expected| entry.path.to_str() == Some(expected))
        })
        .ok_or_else(refused)?;
    let again = retained(services, ctx, call_id)?;
    if again.lease != call.lease || again.record.session_revision != call.record.session_revision {
        return Err(refused());
    }
    let actor = run_id.map_or_else(
        || format!("agent:mcp:{}", call.record.session),
        |run| format!("agent:{run}"),
    );
    Ok(json!({
        "thread_id":target.thread_id,"worktree_path":target.path,"roots":target.roots,
        "actor":actor,"account_epoch":call.lease.epoch,"run_id":run_id,
    }))
}

/// Tools that only look at a draft; every other canvas or video tool counts as a write.
fn is_read_only(tool: &str) -> bool {
    matches!(
        tool,
        "canvas_read"
            | "canvas_describe"
            | "canvas_selection"
            | "canvas_get_jsx"
            | "canvas_screenshot"
            | "canvas_query"
            | "canvas_export_code"
            | "canvas_models"
            | "canvas_generation_status"
            | "canvas_tools"
            | "canvas_tool_schema"
            | "canvas_call"
            | "video_models"
            | "video_generation_status"
            | "video_timeline_verify"
            | "video_media_probe"
            | "video_timeline_read"
            | "video_motion_blocks"
            | "video_motion_check"
            | "video_timeline_look"
            | "video_render_status"
    )
}

#[cfg(test)]
mod tests {
    use super::is_read_only;

    #[test]
    fn the_video_tools_that_only_read_are_not_drafted_as_writes() {
        for tool in [
            "video_models",
            "video_generation_status",
            "video_timeline_verify",
            "video_timeline_read",
            "video_media_probe",
            "video_motion_blocks",
            "video_motion_check",
            "video_timeline_look",
            "video_render_status",
        ] {
            assert!(is_read_only(tool), "{tool} only reads");
        }
        for tool in [
            "video_open",
            "video_timeline_edit",
            "video_motion_write",
            "video_generate_audio",
            "video_render_start",
            "canvas_update",
        ] {
            assert!(!is_read_only(tool), "{tool} writes");
        }
    }
}
