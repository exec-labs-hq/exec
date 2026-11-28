//! One accepted paid generation (contracts 13.3). It retains the exact Project and
//! Connection, the Grant, the capability, the slot and memory hold, and one 150-second
//! deadline measured from admission. Every external or document effect repeats `check`;
//! blocking closures repeat the synchronous `check_local` fences.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde_json::Value;

use super::fences::{BoxFuture, Fences};
use super::registry::WorkHold;
use crate::studio::{
    authority::Grant,
    deadline::Deadline,
    host::{errors, Connection},
    retained_file_call::{dispatch_owned_call, OwnedHostCall},
    state::{Project, StudioState},
    video::job::cancel::CancelToken,
};

pub(crate) const JOB_DEADLINE: Duration = Duration::from_secs(150);
pub(crate) const AUDIO_JOB_DEADLINE: Duration = Duration::from_secs(240);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum JobKind {
    Image,
    Audio,
    Transcribe,
}

impl JobKind {
    pub(crate) fn deadline(self) -> Duration {
        match self {
            Self::Image => JOB_DEADLINE,
            Self::Audio | Self::Transcribe => AUDIO_JOB_DEADLINE,
        }
    }
}

/// Who asked for the images. Never serialized, never taken from caller JSON.
#[derive(Clone)]
pub(crate) enum Capability {
    Person { client_id: String },
    Run { run_id: String },
}

/// Optional S9 retained trusted-call recheck. It validates the exact MCP principal,
/// session and grant before each asynchronous effect and publication. Console passes None.
pub(crate) type Recheck = Arc<
    dyn Fn(Deadline) -> Pin<Box<dyn Future<Output = Result<(), ServiceError>> + Send>>
        + Send
        + Sync,
>;

pub(crate) struct GenerationJob {
    pub(crate) state: Arc<StudioState>,
    pub(crate) project: Arc<Project>,
    pub(crate) connection: Arc<Connection>,
    pub(crate) grant: Grant,
    pub(crate) capability: Capability,
    pub(crate) hold: WorkHold,
    pub(crate) id: String,
    /// Stable across process restarts and provider replay for asset-only starts.
    pub(super) provider_key: Option<String>,
    pub(crate) kind: JobKind,
    pub(crate) deadline: Deadline,
    pub(crate) cancel: CancelToken,
    pub(crate) _lease: crate::studio::host_bridge::OwnedLease,
    /// The one retained set of checks (contracts 13.6); the optional S9 `Recheck` lives inside.
    pub(super) fences: Arc<Fences>,
}

impl GenerationJob {
    /// The Host actor string for this capability (person:<user> or agent:<run>).
    pub(crate) fn actor(&self) -> String {
        match &self.capability {
            Capability::Person { .. } => self.grant.actor.clone(),
            Capability::Run { run_id } => format!("agent:{run_id}"),
        }
    }

    /// Host identity fields for begin/complete/fail origins.
    pub(crate) fn identity(&self) -> Value {
        match &self.capability {
            Capability::Person { client_id } => serde_json::json!({"clientId":client_id}),
            Capability::Run { run_id } => serde_json::json!({"runId":run_id}),
        }
    }

    /// Full reauthorization before each effect, at the original job deadline.
    pub(crate) async fn check(&self) -> Result<(), ServiceError> {
        self.fences.check_at(self.deadline).await
    }

    /// Synchronous fences for blocking work, at the original job deadline.
    pub(crate) fn check_local(&self) -> Result<(), ServiceError> {
        self.fences.check_local_at(self.deadline)
    }

    /// Failure-only settlement (`generation.fail`) with its own short grace deadline, through
    /// the extracted entry below and the job's existing hold and shared fences.
    pub(crate) async fn settle(
        &self,
        mut args: Value,
        grace: Deadline,
    ) -> Result<Value, ServiceError> {
        args["projectId"] = Value::String(self.project.id.clone());
        let call = OwnedHostCall {
            project: self.project.clone(),
            connection: self.connection.clone(),
            blobs: self.state.blobs.clone(),
            io: self.state.io.clone(),
            deadline: grace,
            request_id: self.state.host.next_request_id()?,
        };
        let connected = {
            let state = self.state.clone();
            let connection = self.connection.clone();
            let epoch = self.grant.local_epoch;
            move || {
                state
                    .host
                    .current_connection(epoch, connection.generation)
                    .is_some_and(|current| Arc::ptr_eq(&current, &connection))
            }
        };
        let authority = {
            let fences = self.fences.clone();
            move |deadline: Deadline| -> BoxFuture<'static, Result<(), ServiceError>> {
                // Repeatable: clone the retained Arc inside each invocation.
                let fences = fences.clone();
                Box::pin(async move { fences.check_at(deadline).await })
            }
        };
        settle_failure(
            call,
            "generation.fail",
            args,
            (self.hold.clone(), self.state.host.owned_lease()),
            connected,
            authority,
        )
        .await
    }

    /// Blocking work retains the hold and an I/O permit, and repeats `check_local` around it.
    pub(crate) async fn blocking<T, F>(self: &Arc<Self>, work: F) -> Result<T, ServiceError>
    where
        T: Send + 'static,
        F: FnOnce(&GenerationJob) -> Result<T, ServiceError> + Send + 'static,
    {
        self.check().await?;
        let io = self
            .state
            .io
            .clone()
            .try_acquire_owned()
            .map_err(|_| errors::busy())?;
        let job = self.clone();
        let task = tauri::async_runtime::spawn_blocking(move || {
            let _io = io;
            job.check_local()?;
            let result = work(&job)?;
            job.check_local()?;
            Ok(result)
        });
        // The hold lives inside `job` (a clone of this Arc) until the closure ends, so a
        // timeout here never releases capacity for work that is still running.
        let result = tokio::time::timeout(self.deadline.remaining(self.kind.deadline())?, task)
            .await
            .map_err(|_| errors::timeout())?
            .map_err(|_| errors::unavailable())??;
        self.check().await?;
        Ok(result)
    }
}

/// Failure-only settlement entry (contracts 13.6). The shared `before_effect` runs before the
/// send and again after settlement; each run checks that the SAME Host connection is still
/// current AND awaits a fresh full `authority(call.deadline)` future (`Fences::check_at` at the
/// grace deadline; repeatable `Fn`, cloning its Arc inside each invocation). A refusal before
/// the send sends nothing; a refusal after settlement prevents publication without canceling the
/// accepted work or releasing its owner. No separate settlement path or owner exists.
pub(in crate::studio) async fn settle_failure<O: Send + 'static>(
    call: OwnedHostCall,
    op: &'static str,
    args: Value,
    owner: O,
    connected: impl Fn() -> bool,
    authority: impl Fn(Deadline) -> BoxFuture<'static, Result<(), ServiceError>>,
) -> Result<Value, ServiceError> {
    let deadline = call.deadline;
    let live = || {
        let authorized = connected().then(|| authority(deadline));
        async move {
            match authorized {
                Some(check) => check.await,
                None => Err(errors::unavailable()),
            }
        }
    };
    dispatch_owned_call(call, op, args, owner, live).await
}
