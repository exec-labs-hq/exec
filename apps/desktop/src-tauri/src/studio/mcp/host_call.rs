//! One host-routed Canvas call. Order is the contract: native admission -> pure routing -> daemon
//! `authorize_studio_mcp` -> existing person Grant -> project/hidden client -> RUN binding -> recorded
//! `commands::call_checked` with the MCP recheck at both existing authority points. A host failure is
//! published ONLY through `errors::publish`, which rechecks authority first.
use std::sync::Arc;

use exec_daemon::wire::WireToolContext;
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ToolOutcome, ToolOutput};
use serde_json::{Map, Value};

use super::authority_call::{
    authorize, recheck as make_recheck, recheck_worktrees, Recheck, Target,
};
use super::errors;
use super::identity::{hidden_client_id, Authority};
use super::route::route;
use crate::studio::{
    authority::{self, Grant},
    commands::call_checked,
    deadline::Deadline,
    host::{errors as host_errors, CallFailure},
    project_access,
    state::{Project, StudioState},
};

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

/// The failure-finalization path (extracted from `run`; REPAIRED after both genuine baseline REDs: every failure
/// after authority is rechecked before publication). The slot is `Some` once authority was obtained.
pub(super) async fn finalize(
    result: Result<ToolOutput, Failure>,
    deadline: Deadline,
    recheck: Option<Recheck>,
) -> ToolOutcome {
    match result {
        Ok(output) => Ok(output),
        Err(failure) => {
            let failure = match failure {
                Failure::Early(error) => CallFailure::from(error),
                Failure::Late(failure) => failure,
            };
            match recheck {
                // Authority was obtained: ANY failure (grant/open/run/host) rechecks first (contracts 12.1).
                Some(check) => {
                    Err(errors::publish(failure, deadline, |deadline| check(deadline)).await)
                }
                // Truly pre-authorization validation: nothing private exists; fixed copy only.
                None => Err(errors::tool(&failure.error)),
            }
        }
    }
}

pub(super) enum Failure {
    Early(ServiceError),
    Late(CallFailure),
}
impl From<ServiceError> for Failure {
    fn from(error: ServiceError) -> Self {
        Self::Early(error)
    }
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
    let plan = route(tool, args)?; // pure: refuses before any effect
    let _lease = state.host.lease();
    if !args.contains_key("canvas") && matches!(tool, "canvas_tools" | "canvas_tool_schema") {
        let super::route::Call::Tool {
            tool: host_tool,
            args: call_args,
        } = &plan.call
        else {
            return Err(host_errors::unavailable().into());
        };
        super::authority_call::worktrees(state, &context.call_id, deadline, epoch).await?;
        *slot = Some(recheck_worktrees(state, context.call_id.clone(), epoch));
        let value = state
            .host
            .call(
                epoch,
                "tool.discover",
                serde_json::json!({"tool": host_tool, "args": call_args}),
                deadline,
            )
            .await?;
        super::authority_call::worktrees(state, &context.call_id, deadline, epoch).await?;
        return shape(&plan, value).map_err(|error| Failure::Late(error.into()));
    }
    let opened = open_canvas(state, session, context, args, deadline, epoch, slot).await?;
    super::host_timeline::require_writable_grant(plan.mutating, &opened.grant, &opened.project)?;
    let (project, authority, recheck) = (opened.project, opened.authority, opened.recheck);
    let _timeline_write =
        super::host_timeline::acquire_timeline_write_if_needed(tool, &project, deadline).await?;
    if let Some(run) = authority.run_id.as_deref().filter(|_| plan.mutating) {
        verify_run(&project, run, &authority)?;
    }
    let (operation, envelope) = envelope(&plan, &project.id, &authority);
    let value = call_checked(state, &project, operation, envelope, deadline, |deadline| {
        recheck(deadline)
    })
    .await
    .map_err(Failure::Late)?;
    shape(&plan, value).map_err(|error| Failure::Late(error.into()))
}

/// The account is signed in and still the one the call was admitted under.
pub(super) async fn sign_in(state: &Arc<StudioState>, epoch: u64) -> Result<(), ServiceError> {
    state
        .auth
        .ensure(0)
        .await
        .map_err(|_| ServiceError::new("signed_out", "Sign in to continue.", false))?;
    state.require_epoch(epoch)
}

/// A canvas the daemon authorized for this exact call, opened for the hub session's hidden client.
pub(super) struct Opened {
    pub(super) project: Arc<Project>,
    pub(super) grant: Grant,
    pub(super) authority: Authority,
    pub(super) recheck: Recheck,
}

/// The authorization prefix shared by every `canvas`-targeted tool (after `sign_in`): canvas and
/// run identity, discovery, daemon authority, the person Grant and the hidden-client project. The
/// recheck slot is filled as soon as authority exists, so every later failure rechecks first.
pub(super) async fn open_canvas(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<Opened, Failure> {
    let canvas = text(args, "canvas")?.ok_or_else(host_errors::invalid)?;
    let run_id = text(args, "run_id")?;
    let found = super::discovery::locate_fenced(
        slot,
        || recheck_worktrees(state, context.call_id.clone(), epoch),
        || super::discovery::locate(state, &context.call_id, &canvas, epoch, deadline),
    )
    .await?;
    let target = Target {
        call_id: context.call_id.clone(),
        canvas: Some(canvas.clone()),
        worktree: Some(found.worktree.clone()),
        run_id,
    };
    let authority = authorize(state, &target, deadline, epoch).await?;
    let recheck = make_recheck(state, target, epoch);
    *slot = Some(recheck.clone());
    let grant = authority::authorize(state, &authority.thread_id, deadline).await?;
    if grant.worktree != authority.worktree || grant.account_epoch != authority.account_epoch {
        return Err(host_errors::unavailable().into());
    }
    let slug = found
        .entry
        .get("slug")
        .and_then(Value::as_str)
        .ok_or_else(host_errors::unavailable)?;
    let project = open_project(state, session, &grant, &canvas, slug, &recheck, deadline).await?;
    if project.grant.thread_id != authority.thread_id {
        return Err(host_errors::unavailable().into());
    }
    Ok(Opened {
        project,
        grant,
        authority,
        recheck,
    })
}

/// Existing hidden-client open pattern: bound to the hub session, person actor, idempotent when already bound.
pub(super) async fn open_project(
    state: &Arc<StudioState>,
    session: &str,
    grant: &Grant,
    canvas: &str,
    slug: &str,
    recheck: &Recheck,
    deadline: Deadline,
) -> Result<Arc<Project>, ServiceError> {
    let client = hidden_client_id(session);
    if let Ok(project) = state.project(canvas, Some(&client)) {
        return Ok(project);
    }
    // The provider task already holds the global admission permit, as `open_checked` requires.
    let before_effect = |deadline: Deadline| {
        let (state, recheck, expected) = (state.clone(), recheck.clone(), grant.clone());
        async move {
            recheck(deadline).await?;
            let current = authority::authorize(&state, &expected.thread_id, deadline).await?;
            authority::same_grant(&expected, &current)
        }
    };
    Ok(project_access::open_checked(
        state,
        grant,
        project_access::OpenTarget {
            root: crate::studio::files::Root::Saved,
            slug,
            observation: &mut project_access::OpeningObservation::inert(),
        },
        &client,
        None,
        deadline,
        before_effect,
    )
    .await?
    .project)
}

pub(super) fn verify_run(
    project: &Arc<Project>,
    run: &str,
    authority: &Authority,
) -> Result<(), ServiceError> {
    let runs = project
        .runs
        .lock()
        .map_err(|_| host_errors::unavailable())?;
    let binding = runs.get(run).ok_or_else(host_errors::invalid)?;
    if binding.project_id != project.id
        || binding.thread_id != project.grant.thread_id
        || binding.actor != authority.actor
        || binding.local_epoch != project.grant.local_epoch
        || binding.account_epoch != authority.account_epoch
        || binding.phase != "running"
    {
        return Err(host_errors::invalid());
    }
    Ok(())
}

fn text(args: &Map<String, Value>, key: &str) -> Result<Option<String>, ServiceError> {
    match args.get(key) {
        None => Ok(None),
        Some(Value::String(value))
            if !value.is_empty() && value.len() <= super::route::HOST_ID_MAX =>
        {
            Ok(Some(value.clone()))
        }
        Some(_) => Err(host_errors::invalid()),
    }
}

#[path = "host_shape.rs"]
mod host_shape;
pub(super) use host_shape::{envelope, shape};

#[cfg(test)]
#[path = "host_call_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "finalize_tests.rs"]
mod finalize_tests;
