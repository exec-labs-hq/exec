//! The two native-to-daemon authority calls (contracts 12.4) as awaitable owners. Each runs in the existing
//! bounded blocking pool with the existing 5 s supervisor watchdog and repeats the captured local epoch.
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::Value;

use super::identity::{parse, Authority};
use crate::studio::{deadline::Deadline, state::StudioState};

/// One authority recheck, reusable at every effect boundary and before any error publication.
pub(super) type Recheck = Arc<
    dyn Fn(Deadline) -> Pin<Box<dyn Future<Output = Result<(), ServiceError>> + Send>>
        + Send
        + Sync,
>;

/// Unsized-coercion helper: closures returning `Box::pin(async ..)` do not coerce to the boxed trait object alone.
pub(super) fn boxed<F>(future: F) -> Pin<Box<dyn Future<Output = Result<(), ServiceError>> + Send>>
where
    F: Future<Output = Result<(), ServiceError>> + Send + 'static,
{
    Box::pin(future)
}

#[derive(Clone)]
pub(super) struct Target {
    pub(super) call_id: String,
    pub(super) canvas: Option<String>,
    pub(super) worktree: Option<String>,
    pub(super) run_id: Option<String>,
    pub(super) draft: bool,
}

pub(super) async fn authorize(
    state: &Arc<StudioState>,
    target: &Target,
    deadline: Deadline,
    epoch: u64,
) -> Result<Authority, ServiceError> {
    state.require_epoch(epoch)?;
    let supervisor = state.daemon.clone();
    let target = target.clone();
    let value = state
        .blocking(deadline, Duration::from_secs(8), move || {
            supervisor.authorize_studio_mcp(
                target.call_id,
                target.canvas,
                target.worktree,
                target.run_id,
                target.draft,
            )
        })
        .await?;
    state.require_epoch(epoch)?;
    parse(value)
}

pub(super) fn recheck(state: &Arc<StudioState>, target: Target, epoch: u64) -> Recheck {
    let state = state.clone();
    super::work::retain(Arc::new(move |deadline| {
        let (state, target) = (state.clone(), target.clone());
        boxed(async move {
            authorize(&state, &target, deadline, epoch)
                .await
                .map(|_| ())
        })
    }))
}

/// Recheck for calls whose authority is the worktree listing (`canvas_list`): the same daemon operation again.
pub(super) fn recheck_worktrees(state: &Arc<StudioState>, call_id: String, epoch: u64) -> Recheck {
    let state = state.clone();
    super::work::retain(Arc::new(move |deadline| {
        let (state, call_id) = (state.clone(), call_id.clone());
        boxed(async move {
            worktrees(&state, &call_id, deadline, epoch)
                .await
                .map(|_| ())
        })
    }))
}

#[derive(Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Listed {
    pub(super) thread_id: String,
    pub(super) worktree_path: String,
    pub(super) roots: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Listing {
    pub(super) worktrees: Vec<Listed>,
    #[serde(default)]
    pub(super) allow_drafts: bool,
    pub(super) drawing: Option<DrawingAccess>,
    account_epoch: u64,
}

#[derive(Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct DrawingAccess {
    pub(super) reads: bool,
    pub(super) writes: bool,
    pub(super) history: bool,
}

/// `authorize_studio_worktrees`: at most 200 entries, each bounded; nothing here is a path grant by itself.
pub(super) fn parse_listing(value: Value) -> Result<Listing, ServiceError> {
    let listing: Listing =
        serde_json::from_value(value).map_err(|_| crate::studio::host::errors::unavailable())?;
    let bounded = |text: &str, maximum: usize| !text.trim().is_empty() && text.len() <= maximum;
    if listing.account_epoch == 0
        || listing.worktrees.len() > 200
        || listing.worktrees.iter().any(|item| {
            !bounded(&item.thread_id, 512)
                || !bounded(&item.worktree_path, 4096)
                || item.roots.is_empty()
                || item.roots.len() > 2048
                || item.roots.iter().any(|root| !bounded(root, 4096))
        })
    {
        return Err(crate::studio::host::errors::unavailable());
    }
    Ok(listing)
}

pub(super) async fn worktrees(
    state: &Arc<StudioState>,
    call_id: &str,
    deadline: Deadline,
    epoch: u64,
) -> Result<Listing, ServiceError> {
    state.require_epoch(epoch)?;
    let supervisor = state.daemon.clone();
    let call_id = call_id.to_owned();
    let value = state
        .blocking(deadline, Duration::from_secs(8), move || {
            supervisor.authorize_studio_worktrees(call_id)
        })
        .await?;
    state.require_epoch(epoch)?;
    parse_listing(value)
}
