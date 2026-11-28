//! Agent entry point for saving its authorized timeline as an offline folder.
use std::sync::Arc;

use exec_daemon::wire::WireToolContext;
use exec_mcp_protocol::tool::ToolOutput;
use serde_json::{Map, Value};

use super::authority_call::Recheck;
use super::host_call::{open_video, verify_run, Failure};
use super::video_call::check_write_allowed;
use crate::studio::{
    deadline::Deadline,
    state::StudioState,
    video::project_package::{save, PackageRequest},
};

pub(super) async fn run(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<ToolOutput, Failure> {
    let opened = open_video(state, session, context, args, deadline, epoch, slot).await?;
    check_write_allowed(opened.grant.read_only)?;
    if let Some(run_id) = opened.authority.run_id.as_deref() {
        verify_run(&opened.project, run_id, &opened.authority)?;
    }
    let check = opened.recheck;
    let _lease = opened.lease;
    let result = save(
        state,
        PackageRequest {
            project: opened.project,
            client_id: opened.client_id,
            caller_actor: Some(opened.authority.actor),
            folder: None,
            deadline,
        },
        move |deadline| check(deadline),
    )
    .await?;
    Ok(ToolOutput::from(result))
}
