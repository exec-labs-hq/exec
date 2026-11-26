//! The existing job checks as one retained, injectable value (contracts 13.6). The closure
//! bodies are the `GenerationJob::check` / `check_local` bodies of handoff 4 moved without any
//! change of authority. One `Arc<Fences>` lives on the job; there is no second copy.

use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use exec_domain::reliability::ServiceError;

use super::job::{Capability, Recheck, AUDIO_JOB_DEADLINE};
use crate::studio::{
    authority::{self, Grant},
    deadline::Deadline,
    host::{errors, Connection},
    state::{Project, StudioState},
    video::job::cancel::CancelToken,
};

pub(in crate::studio) type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub(super) struct Fences {
    /// Account, same Grant and the exact Project Arc.
    pub(super) authorize:
        Arc<dyn Fn(Deadline) -> BoxFuture<'static, Result<(), ServiceError>> + Send + Sync>,
    /// Synchronous: deadline, live project and client, same Connection, live run binding.
    pub(super) local: Arc<dyn Fn(Deadline) -> Result<(), ServiceError> + Send + Sync>,
    pub(super) recheck: Option<Recheck>,
    /// Contracts 13.9: set once the one paid POST has returned or failed after dispatch. From
    /// then on a check no longer needs the starting client, the run binding or the MCP recheck.
    pub(super) retained: Arc<AtomicBool>,
}

impl Fences {
    /// Remaining time, authorize, then the MCP Recheck, then local. A refusal short-circuits.
    pub(super) async fn check_at(&self, deadline: Deadline) -> Result<(), ServiceError> {
        deadline.remaining(AUDIO_JOB_DEADLINE)?;
        (self.authorize)(deadline).await?;
        if let Some(recheck) = self.recheck.as_ref().filter(|_| !self.is_retained()) {
            recheck(deadline).await?;
        }
        (self.local)(deadline)
    }

    /// Called by the runner right after the paid POST; it never resets.
    pub(super) fn retain_paid(&self) {
        self.retained.store(true, Ordering::Release);
    }

    pub(super) fn is_retained(&self) -> bool {
        self.retained.load(Ordering::Acquire)
    }

    /// The same synchronous part, for blocking closures.
    pub(super) fn check_local_at(&self, deadline: Deadline) -> Result<(), ServiceError> {
        deadline.remaining(AUDIO_JOB_DEADLINE)?;
        (self.local)(deadline)
    }

    pub(super) fn live(
        state: Arc<StudioState>,
        project: Arc<Project>,
        connection: Arc<Connection>,
        grant: Grant,
        capability: Capability,
        recheck: Option<Recheck>,
        cancel: CancelToken,
    ) -> Self {
        let client = match &capability {
            Capability::Person { client_id } => Some(client_id.clone()),
            Capability::Run { .. } => None,
        };
        let retained = Arc::new(AtomicBool::new(false));
        let authorize: Arc<
            dyn Fn(Deadline) -> BoxFuture<'static, Result<(), ServiceError>> + Send + Sync,
        > = {
            let (state, project, grant, client, retained) = (
                state.clone(),
                project.clone(),
                grant.clone(),
                client.clone(),
                retained.clone(),
            );
            // Repeatable: every invocation clones the retained Arcs instead of moving them.
            Arc::new(
                move |deadline: Deadline| -> BoxFuture<'static, Result<(), ServiceError>> {
                    let (state, project, grant, client) = (
                        state.clone(),
                        project.clone(),
                        grant.clone(),
                        client.clone(),
                    );
                    // A retained job no longer needs its starting client attached.
                    let client = client.filter(|_| !retained.load(Ordering::Acquire));
                    Box::pin(async move {
                        let (current, latest) =
                            authority::project(&state, &project.id, client.as_deref(), deadline)
                                .await?;
                        authority::same_grant(&grant, &latest)?;
                        if !Arc::ptr_eq(&current, &project) {
                            return Err(errors::unavailable());
                        }
                        Ok(())
                    })
                },
            )
        };
        let local: Arc<dyn Fn(Deadline) -> Result<(), ServiceError> + Send + Sync> = {
            let retained = retained.clone();
            Arc::new(move |deadline: Deadline| {
                deadline.remaining(AUDIO_JOB_DEADLINE)?;
                if cancel.is_cancelled() {
                    return Err(ServiceError::new(
                        "cancelled",
                        "Generation was stopped.",
                        false,
                    ));
                }
                let retained = retained.load(Ordering::Acquire);
                let client = client.as_deref().filter(|_| !retained);
                let current = state.project(&project.id, client)?;
                let live = state
                    .host
                    .current_connection(grant.local_epoch, connection.generation)
                    .ok_or_else(errors::unavailable)?;
                if !Arc::ptr_eq(&current, &project) || !Arc::ptr_eq(&live, &connection) {
                    return Err(errors::unavailable());
                }
                if let (Capability::Run { run_id }, false) = (&capability, retained) {
                    let runs = project.runs.lock().map_err(|_| errors::unavailable())?;
                    let bound = runs.get(run_id).is_some_and(|run| {
                        run.phase == "running"
                            && run.project_id == project.id
                            && run.thread_id == grant.thread_id
                            && run.local_epoch == grant.local_epoch
                            && run.account_epoch == grant.account_epoch
                            && run.actor == format!("agent:{run_id}")
                    });
                    if !bound {
                        return Err(errors::unavailable());
                    }
                }
                Ok(())
            })
        };
        Self {
            authorize,
            local,
            recheck,
            retained,
        }
    }
}
