//! Console-only entry points use one deadline and repeat native account/worktree authority.
mod canvas_control;
mod canvas_create;
mod canvas_reserve;
mod clipboard;
mod export;
mod export_fig;
mod export_job;
mod export_png;
mod file_operations;
mod fonts;
mod generated_audio;
mod generation;
mod import_fig;
mod media;
mod media_input;
mod motion3d;
mod motion_import;
mod person_origin;
mod projects;
mod runs;
mod sync;
mod viewport_input;

pub(crate) use super::validation::{id, validate_update};
pub(crate) use canvas_control::*;
pub(crate) use canvas_create::*;
pub(crate) use canvas_reserve::*;
pub(crate) use clipboard::*;
pub(crate) use export::*;
pub(crate) use export_fig::*;
pub(crate) use export_png::*;
pub(crate) use file_operations::*;
pub(crate) use fonts::*;
pub(crate) use generated_audio::*;
pub(crate) use generation::*;
pub(crate) use import_fig::*;
pub(crate) use media::*;
pub(crate) use motion3d::*;
pub(crate) use motion_import::*;
pub(crate) use projects::*;
pub(crate) use runs::*;
pub(crate) use sync::*;

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::Value;

use super::{
    deadline::Deadline,
    files,
    host::{errors, CallFailure},
    state::{Project, StudioState},
};

async fn admission(
    webview: &CallerWebview,
    state: &Arc<StudioState>,
) -> Result<(Deadline, tokio::sync::OwnedSemaphorePermit), ServiceError> {
    admission_with_deadline(webview, state, Duration::from_secs(42)).await
}

pub(in crate::studio) async fn admission_with_deadline(
    webview: &CallerWebview,
    state: &Arc<StudioState>,
    budget: Duration,
) -> Result<(Deadline, tokio::sync::OwnedSemaphorePermit), ServiceError> {
    if !crate::ui_webview::is_primary(webview) || !super::popout::is_studio_window(webview.label())
    {
        return Err(ServiceError::new(
            "forbidden",
            "This action is unavailable here.",
            false,
        ));
    }
    let deadline = Deadline(std::time::Instant::now() + budget);
    let permit = state
        .admission
        .clone()
        .try_acquire_owned()
        .map_err(|_| errors::busy())?;
    let epoch = state.auth.transition_epoch();
    crate::auth::require_workspace_session(
        &state.app,
        &state.auth,
        deadline.remaining(budget.min(Duration::from_secs(20)))?,
    )
    .await?;
    state.require_epoch(epoch)?;
    Ok((deadline, permit))
}

/// Console entry: a successful no-op recheck, and a private failure mapped back to its UNCHANGED
/// canonical `ServiceError` (no conflict details ever reach Console JSON).
pub(crate) async fn call(
    state: &Arc<StudioState>,
    project: &Arc<Project>,
    operation: &str,
    args: Value,
    deadline: Deadline,
) -> Result<Value, ServiceError> {
    call_checked(state, project, operation, args, deadline, |_| async {
        Ok(())
    })
    .await
    .map_err(|failure| failure.error)
}

/// The existing retained call with an MCP recheck. `recheck` runs after BOTH existing project/same-grant
/// checks: immediately before dispatch, and after the successful response has been received and decoded.
/// Preparation, physical exchange ownership, the single deadline and persisted/local account checks are
/// the unchanged body of the former `call`. A host failure returns its private context; the caller
/// must recheck its own authority BEFORE exposing any error or detail.
pub(crate) async fn call_checked<R, Fut>(
    state: &Arc<StudioState>,
    project: &Arc<Project>,
    operation: &str,
    args: Value,
    deadline: Deadline,
    recheck: R,
) -> Result<Value, CallFailure>
where
    R: Fn(Deadline) -> Fut,
    Fut: Future<Output = Result<(), ServiceError>>,
{
    state.require_epoch(project.grant.local_epoch)?;
    let _lease = state.host.lease();
    let grant = project.grant.clone();
    let slug = project.slug.clone();
    let root = project.root;
    let expected = project.directory.clone();
    state
        .blocking(deadline, Duration::from_secs(42), move || {
            if files::project(&grant, root, &slug)? != expected {
                return Err(errors::invalid());
            }
            Ok(())
        })
        .await?;
    let generation = project
        .generation
        .load(std::sync::atomic::Ordering::Acquire);
    let connection = state
        .host
        .current_connection(project.grant.local_epoch, generation)
        .ok_or_else(errors::unavailable)?;
    let prepared = state
        .blobs
        .send(
            project.clone(),
            connection.clone(),
            super::blobs::SendRequest {
                request_id: state.host.next_request_id()?,
                operation,
                value: args,
            },
            deadline,
            state.io.clone(),
        )
        .await?;
    // Preparation can await disk work. Repeat persisted and local authority before purchase/effect.
    let (current, latest) = super::authority::project(state, &project.id, None, deadline).await?;
    super::authority::same_grant(&project.grant, &latest)?;
    if !Arc::ptr_eq(&current, project) || state.host.generation() != generation {
        return Err(errors::unavailable().into());
    }
    recheck(deadline).await?;
    let value = prepared.dispatch()?.wait_detailed().await?;
    let value = state
        .blobs
        .receive(
            project.clone(),
            connection,
            value,
            deadline,
            state.io.clone(),
        )
        .await?;
    let (current, latest) = super::authority::project(state, &project.id, None, deadline).await?;
    super::authority::same_grant(&project.grant, &latest)?;
    if !Arc::ptr_eq(&current, project) || state.host.generation() != generation {
        return Err(errors::unavailable().into());
    }
    recheck(deadline).await?;
    state.require_epoch(project.grant.local_epoch)?;
    Ok(value)
}
