//! Accepted-import orchestration for `studio_motion_import`: reserve, stage, prepare, then commit.
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use ring::digest::{digest, SHA256};
use serde_json::{json, Value};
use tokio::sync::oneshot;

use super::receipts::{self, Reservation, Reserved};
use super::source::{picked_source, worktree_source, PickedSource};
use super::stage::{make_stage, publish, sweep_orphaned_stages, SettledStage};
use super::{bounded_field, errors_helper, recheck, rendered, sanitize};
use super::{COOPERATIVE_DEADLINE_MARGIN, MAX_GUIDE_BYTES};
use crate::studio::{
    authority, deadline::Deadline, events, file_settlement, files, host::errors, state::StudioState,
};

enum Prep {
    Cached(Value),
    Staged(Box<Staged>),
}

struct Staged {
    source: PickedSource,
    stage: Arc<SettledStage>,
    reservation: Option<Reservation>,
}

/// Source, snapshot and rendered-clip binding for the retry key.
fn binding(
    grant: &authority::Grant,
    source: &PickedSource,
    snapshot: Option<&str>,
    rendered: Option<&str>,
) -> String {
    let parts = json!([
        grant.account_epoch,
        grant.worktree,
        source.path,
        source.wire_identity(),
        snapshot,
        rendered
    ]);
    digest(&SHA256, parts.to_string().as_bytes())
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub(super) struct ImportOpts<'a> {
    pub request_id: Option<&'a str>,
    pub expected_snapshot_hash: Option<&'a str>,
    pub rendered_clip: Option<&'a str>,
    pub mcp_worktree_authorized: bool,
}

pub(super) async fn import_flow(
    state: &Arc<StudioState>,
    thread_id: &str,
    source_folder: &str,
    opts: ImportOpts<'_>,
    deadline: Deadline,
) -> Result<Value, ServiceError> {
    let grant = authority::authorize(state, thread_id, deadline).await?;
    let _lease = state.host.lease();
    let epoch = grant.local_epoch;
    let prep = state
        .blocking(deadline, Duration::from_secs(42), {
            let (grant, io) = (grant.clone(), state.io.clone());
            let requested = PathBuf::from(source_folder);
            let request_id = opts.request_id.map(str::to_owned);
            let snapshot = opts.expected_snapshot_hash.map(str::to_owned);
            let clip = opts.rendered_clip.map(str::to_owned);
            let mcp_worktree_authorized = opts.mcp_worktree_authorized;
            move || {
                let source = if mcp_worktree_authorized {
                    worktree_source(&grant.worktree, &requested)?
                } else {
                    picked_source(&requested, Some(epoch))?
                };
                // The reservation is claimed before any staging and travels with the work.
                let claim = request_id.map(|request| {
                    let key = receipts::Key {
                        epoch,
                        thread: grant.thread_id.clone(),
                        request,
                    };
                    receipts::reserve(
                        key,
                        binding(&grant, &source, snapshot.as_deref(), clip.as_deref()),
                    )
                });
                let reservation = match claim {
                    Some(Reserved::Cached(cached)) => return Ok(Prep::Cached(cached)),
                    Some(Reserved::Busy) => return Err(errors::busy()),
                    Some(Reserved::Conflict) => return Err(errors_helper::refused_source()),
                    Some(Reserved::Owner(guard)) => Some(guard),
                    None => None,
                };
                let root = files::motion_import_stages(&grant)?;
                sweep_orphaned_stages(&root);
                // Wrapped here so a reply that arrives after the deadline still cleans up.
                let stage = SettledStage::new(make_stage(&root)?, io);
                Ok(Prep::Staged(Box::new(Staged {
                    source,
                    stage,
                    reservation,
                })))
            }
        })
        .await?;
    let Staged {
        source,
        stage,
        reservation,
    } = match prep {
        Prep::Cached(cached) => {
            recheck(state, &grant, deadline).await?;
            return Ok(cached);
        }
        Prep::Staged(staged) => *staged,
    };
    recheck(state, &grant, deadline).await?;
    let (operation, args) = match opts.rendered_clip {
        Some(relative) => (
            "editor.prepareRenderedMotionImport",
            rendered::stage(state, &grant, deadline, &source, stage.clone(), relative).await?,
        ),
        None => {
            let mut args = json!({"sourceDirectory": source.path, "stageDirectory": stage.path()});
            if let Some(hash) = opts.expected_snapshot_hash {
                args["expectedSnapshotHash"] = Value::String(hash.to_owned());
            }
            if let Some(identity) = source.wire_identity() {
                args["importSourceIdentity"] = identity;
            }
            ("editor.prepareMotionImport", args)
        }
    };
    let connection = state.host.ensure(epoch, deadline).await?;
    recheck(state, &grant, deadline).await?;
    let outer_duration = deadline.remaining(Duration::from_secs(30))?;
    let host_duration = outer_duration
        .saturating_sub(COOPERATIVE_DEADLINE_MARGIN)
        .max(Duration::from_millis(250));
    let request_id = state.host.next_request_id()?;
    let ticket = connection.request(request_id, operation, args, host_duration)?;
    let (sender, receiver) = oneshot::channel();
    let conn_for_settle = connection.clone();
    let stage_for_settle = stage.clone();
    tauri::async_runtime::spawn(async move {
        // Ownership of the stage lasts until the Host actually settles or exits.
        let _stage_hold = stage_for_settle;
        let settled = file_settlement::settle(ticket, &conn_for_settle).await;
        let _ = sender.send(settled);
    });

    let reply = match tokio::time::timeout(outer_duration, receiver).await {
        Ok(Ok(Ok(val))) => val,
        Ok(Ok(Err(err))) => {
            return Err(sanitize(
                err,
                &[&source.path, stage.path(), &grant.worktree],
            ))
        }
        Ok(Err(_)) => return Err(errors::unavailable()),
        Err(_) => {
            // A wedged Host is retired so the retry gets a fresh one; the settle task above
            // keeps the stage until that process has really exited.
            connection.fail(errors::timeout());
            return Err(errors::timeout());
        }
    };

    recheck(state, &grant, deadline).await?;
    match reply.get("kind").and_then(Value::as_str) {
        Some("guide") => {
            let guide = bounded_field(&reply, "guide", MAX_GUIDE_BYTES, false)?;
            Ok(json!({"kind": "guide", "guide": guide}))
        }
        Some("error") => errors_helper::import_failure(&reply),
        Some("project") => {
            let published = state
                .blocking(deadline, Duration::from_secs(42), {
                    let state = state.clone();
                    move || {
                        let published =
                            publish(&state, &grant, &stage, &reply, deadline, |value, dir| {
                                if let Some(owner) = &reservation {
                                    owner.record(value, dir);
                                }
                            })?;
                        if state.require_epoch(grant.local_epoch).is_ok() {
                            events::publish_catalog_change(&state.app, &grant.thread_id);
                        }
                        Ok(published)
                    }
                })
                .await?;
            state.require_epoch(epoch)?;
            Ok(published)
        }
        _ => Err(errors::unavailable()),
    }
}
