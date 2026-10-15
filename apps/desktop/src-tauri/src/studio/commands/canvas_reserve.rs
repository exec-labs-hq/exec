//! Canvas run reservation, session-slot assignment and cleanup application (contracts 12.4.2).
//!
//! Pure over `Arc<Project>`, so owning tests need no AppHandle and no StudioState. Three SEPARATE
//! identity checks exist and are never conflated:
//!  * G1 minting: the binding was minted for this run id (`actor == agent:<run id>`), this project,
//!    this thread and the project grant's captured epochs. `Grant.actor` (`person:<user>`) is never read.
//!  * G2 live: used only by live effects. The current authority (`authority::project`, the same Arc),
//!    `require_epoch`, G1 and `phase == "running"`.
//!  * G3 retained: cleanup and manual close. G1 against the binding's OWN captured epochs and the same
//!    retained Arc. It never calls `require_epoch`, so a dead epoch cannot prevent owner cleanup.
//!
//! No callback ever runs under `project.runs`.

use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use uuid::Uuid;

use crate::studio::{
    canvas_cleanup::CanvasHarnessCleanup,
    host::errors,
    state::{Project, RunBinding, SessionSlot},
};

const MAX_RUNS: usize = 128;

pub(crate) struct Reserved {
    pub(crate) run_id: String,
    /// The EXACT admitted project the run was reserved on.
    pub(crate) project: Arc<Project>,
}

/// What the slot must be for an assignment to proceed. `None` is the only first-assignment expectation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum SessionExpect {
    None,
    Starting,
    Ready(String),
    Closing(String),
}

impl SessionExpect {
    fn matches(&self, slot: &SessionSlot) -> bool {
        match (self, slot) {
            (Self::None, SessionSlot::None) | (Self::Starting, SessionSlot::Starting) => true,
            (Self::Ready(expected), SessionSlot::Ready(id))
            | (Self::Closing(expected), SessionSlot::Closing(id)) => expected == id,
            _ => false,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Recheck {
    /// G2 + G1.
    Live,
    /// G3.
    Retained,
}

fn not_found() -> ServiceError {
    ServiceError::new("not_found", "This canvas run is unavailable.", false)
}

/// G1, against the project grant that was current when the run was reserved.
fn minted(binding: &RunBinding, project: &Project, run_id: &str) -> bool {
    binding.project_id == project.id
        && binding.thread_id == project.grant.thread_id
        && binding.actor == format!("agent:{run_id}")
        && binding.local_epoch == project.grant.local_epoch
        && binding.account_epoch == project.grant.account_epoch
}

/// Inserts exactly `{phase "created", session None}`. Refuses `busy` while any binding of this project
/// still blocks replacement. Terminal bindings with no unresolved session are pruned only to make room.
pub(crate) fn reserve_run(project: &Arc<Project>) -> Result<Reserved, ServiceError> {
    let mut runs = project.runs.lock().map_err(|_| errors::unavailable())?;
    if runs.values().any(RunBinding::blocks_replacement) {
        return Err(errors::busy());
    }
    if runs.len() >= MAX_RUNS {
        runs.retain(|_, binding| binding.blocks_replacement());
        if runs.len() >= MAX_RUNS {
            return Err(errors::busy());
        }
    }
    let run_id = Uuid::new_v4().to_string();
    runs.insert(
        run_id.clone(),
        RunBinding {
            project_id: project.id.clone(),
            thread_id: project.grant.thread_id.clone(),
            actor: format!("agent:{run_id}"),
            local_epoch: project.grant.local_epoch,
            account_epoch: project.grant.account_epoch,
            phase: "created".to_owned(),
            session: SessionSlot::None,
        },
    );
    Ok(Reserved {
        run_id,
        project: project.clone(),
    })
}

/// The checks that need no lock. Live mode asks the epoch BEFORE `runs` is taken.
fn preflight(
    reserved: &Arc<Project>,
    current: &Arc<Project>,
    require_epoch: &dyn Fn(u64) -> Result<(), ServiceError>,
    mode: Recheck,
) -> Result<(), ServiceError> {
    if !Arc::ptr_eq(reserved, current) {
        return Err(errors::unavailable());
    }
    if mode == Recheck::Live {
        require_epoch(reserved.grant.local_epoch)?;
    }
    Ok(())
}

fn verify(
    binding: &RunBinding,
    project: &Project,
    run_id: &str,
    expect: &SessionExpect,
    mode: Recheck,
) -> Result<(), ServiceError> {
    if !minted(binding, project, run_id) {
        return Err(errors::invalid());
    }
    if mode == Recheck::Live && binding.phase != "running" {
        return Err(errors::busy());
    }
    if !expect.matches(&binding.session) {
        return Err(errors::busy());
    }
    Ok(())
}

pub(crate) fn recheck_binding(
    reserved: &Arc<Project>,
    current: &Arc<Project>,
    require_epoch: &dyn Fn(u64) -> Result<(), ServiceError>,
    run_id: &str,
    expect: &SessionExpect,
    mode: Recheck,
) -> Result<RunBinding, ServiceError> {
    preflight(reserved, current, require_epoch, mode)?;
    let runs = reserved.runs.lock().map_err(|_| errors::unavailable())?;
    let binding = runs.get(run_id).ok_or_else(not_found)?;
    verify(binding, reserved, run_id, expect, mode)?;
    Ok(binding.clone())
}

/// Recheck and write under ONE `runs` acquisition. A refusal mutates nothing.
pub(crate) fn assign_session(
    reserved: &Arc<Project>,
    current: &Arc<Project>,
    require_epoch: &dyn Fn(u64) -> Result<(), ServiceError>,
    run_id: &str,
    expect: &SessionExpect,
    mode: Recheck,
    next: SessionSlot,
) -> Result<(), ServiceError> {
    preflight(reserved, current, require_epoch, mode)?;
    let mut runs = reserved.runs.lock().map_err(|_| errors::unavailable())?;
    let binding = runs.get_mut(run_id).ok_or_else(not_found)?;
    verify(binding, reserved, run_id, expect, mode)?;
    binding.session = next;
    Ok(())
}

/// The run holding exactly this slot, for send, respond and close. G1 is checked here too.
pub(crate) fn find_session(
    project: &Project,
    wanted: impl Fn(&SessionSlot) -> bool,
) -> Option<(String, RunBinding)> {
    let runs = project.runs.lock().ok()?;
    runs.iter()
        .find(|(run_id, binding)| wanted(&binding.session) && minted(binding, project, run_id))
        .map(|(run_id, binding)| (run_id.clone(), binding.clone()))
}

/// Pure. Ignores a foreign project, thread, run or captured epoch. `pending` moves an unresolved slot
/// to `Closing(id)`; `retired` moves it to `Closed`. Returns whether the binding changed.
pub(crate) fn apply_cleanup(project: &Project, event: &CanvasHarnessCleanup) -> bool {
    if event.project_id != project.id {
        return false;
    }
    let Ok(mut runs) = project.runs.lock() else {
        return false;
    };
    let Some(binding) = runs.get_mut(&event.run_id) else {
        return false;
    };
    if binding.project_id != event.project_id
        || binding.thread_id != event.thread_id
        || binding.account_epoch != event.account_epoch
        || !minted(binding, project, &event.run_id)
    {
        return false;
    }
    let id = &event.session_id;
    let next = match (event.state.as_str(), &binding.session) {
        ("pending", SessionSlot::Starting | SessionSlot::Uncertain) => {
            SessionSlot::Closing(id.clone())
        }
        ("pending", SessionSlot::Ready(held)) if held == id => SessionSlot::Closing(id.clone()),
        ("retired", SessionSlot::Starting | SessionSlot::Uncertain) => SessionSlot::Closed,
        ("retired", SessionSlot::Ready(held) | SessionSlot::Closing(held)) if held == id => {
            SessionSlot::Closed
        }
        _ => return false,
    };
    binding.session = next;
    true
}

/// A begin that failed BEFORE its host call leaves `{created, None}`; that binding is unusable, so it
/// is dropped. A binding the host call may have touched (`unknown`) is kept and keeps blocking.
pub(crate) fn discard_unbegun(project: &Project, run_id: &str) {
    if let Ok(mut runs) = project.runs.lock() {
        let unbegun = runs.get(run_id).is_some_and(|binding| {
            binding.phase == "created" && binding.session == SessionSlot::None
        });
        if unbegun {
            runs.remove(run_id);
        }
    }
}

/// Codes that prove the request was refused BEFORE anything was created and no daemon slot remains.
/// Everything else (timeouts, transport loss, an unknown code) is uncertain and keeps the run's session
/// occupied until a cleanup event or a manual close resolves it.
pub(crate) fn definitive_refusal(code: &str) -> bool {
    matches!(
        code,
        "busy"
            | "resource_busy"
            | "unsupported_capability"
            | "scoped_session_capacity"
            | "canvas_session_active"
            | "signed_out"
            | "invalid_request"
            | "invalid_harness"
            | "invalid_model"
            | "workspace_unavailable"
            | "harness_unavailable"
    )
}

#[cfg(test)]
#[path = "canvas_reserve_more_tests.rs"]
mod more_tests;
#[cfg(test)]
#[path = "canvas_reserve_tests.rs"]
mod tests;
